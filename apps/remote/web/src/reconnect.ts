// SPDX-License-Identifier: Apache-2.0
// Connection manager: one attempt after another with backoff, pausing while
// the page is hidden. States are plain strings the UI reads directly:
// "connecting", "connected", "retrying in Ns", "failed: <reason>".

import { clearTurnCache, HostPeer } from "./peer.js";
import type { PeerDeps, PeerEvent, PeerConnectionFactory, TurnFetcher } from "./peer.js";
import type { RelaySocket } from "./relay.js";
import { SESSION_EXPIRED_CLOSE_CODE } from "./relay.js";
import type { DeviceKey } from "./crypto.js";
import type { HostRecord } from "./store.js";

export const BACKOFF_SECONDS = [1, 2, 4, 8, 16, 30];
export const RESTART_EXHAUSTED_BACKOFF_SECONDS = [2, 4, 8, 16, 32, 60];
const DISCONNECT_GRACE_MS = 5000;
const COUNTDOWN_TICK_MS = 1000;
// Global deadline for one attempt (relay connect + peer open). Either phase
// can hang forever on a suspended radio — no answer, no close — so the
// attempt itself must give up and re-enter the backoff path.
export const ATTEMPT_TIMEOUT_MS = 25000;
// Coming back visible after longer than this recycles the session
// proactively instead of trusting a possibly zombie socket: a fast,
// predictable re-signal beats a 30s+ ICE-timeout discovery.
export const HIDDEN_RECYCLE_MS = 30000;

export interface Visibility {
  isVisible: () => boolean;
  onChange: (callback: () => void) => () => void;
}

export function documentVisibility(): Visibility {
  return {
    isVisible: () => globalThis.document.visibilityState === "visible",
    onChange: (callback) => {
      const listener = () => callback();
      globalThis.document.addEventListener("visibilitychange", listener);
      return () => globalThis.document.removeEventListener("visibilitychange", listener);
    },
  };
}

export interface Network {
  onOnline: (callback: () => void) => () => void;
}

export function windowNetwork(): Network {
  return {
    onOnline: (callback) => {
      if (
        typeof globalThis.window === "undefined" ||
        typeof globalThis.window.addEventListener !== "function"
      ) {
        return () => {};
      }
      const listener = () => callback();
      globalThis.window.addEventListener("online", listener);
      return () => globalThis.window.removeEventListener("online", listener);
    },
  };
}

export interface ManagerDeps {
  relay: RelaySocket;
  host: HostRecord;
  device: DeviceKey;
  fetchTurn?: TurnFetcher;
  createConnection?: PeerConnectionFactory;
  createPeer?: (deps: PeerDeps) => HostPeer;
  visibility?: Visibility;
  network?: Network;
}

type Phase = "idle" | "attempting" | "open" | "waiting" | "failed";

export class ConnectionManager {
  private readonly deps: ManagerDeps;
  private readonly visibility: Visibility;
  private readonly stateHandlers = new Set<(state: string) => void>();
  private readonly messageHandlers = new Set<(data: string) => void>();
  private phase: Phase = "idle";
  private failures = 0;
  private peer: HostPeer | null = null;
  private unsubscribePeer: (() => void) | null = null;
  private countdown: ReturnType<typeof setInterval> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private attemptTimer: ReturnType<typeof setTimeout> | null = null;
  private stopWatchingVisibility: (() => void) | null = null;
  private stopWatchingRelay: (() => void) | null = null;
  private stopWatchingNetwork: (() => void) | null = null;
  private hiddenAt = 0;
  private attemptId = 0;
  private relayReopening = false;
  private relayReopenTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: ManagerDeps) {
    this.deps = deps;
    this.visibility = deps.visibility ?? documentVisibility();
  }

  onState(handler: (state: string) => void): () => void {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  // Raw data-channel text, for the frame assembler. Only fires while open.
  onMessage(handler: (data: string) => void): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  private emit(state: string): void {
    for (const handler of this.stateHandlers) {
      handler(state);
    }
  }

  start(): void {
    if (this.phase === "attempting" || this.phase === "open" || this.phase === "waiting") {
      return;
    }
    this.failures = 0;
    // One visibility subscription for the manager lifetime: a waiting
    // attempt fires at once on return, and a session left hidden too long
    // recycles instead of trusting a possibly zombie socket.
    this.stopWatchingVisibility?.();
    this.stopWatchingVisibility = this.visibility.onChange(() => {
      if (!this.visibility.isVisible()) {
        this.hiddenAt = Date.now();
        return;
      }
      const hiddenFor = this.hiddenAt > 0 ? Date.now() - this.hiddenAt : 0;
      this.hiddenAt = 0;
      if (this.phase !== "waiting" && this.phase !== "open" && this.phase !== "attempting") {
        return;
      }
      if (hiddenFor >= HIDDEN_RECYCLE_MS) {
        this.reconnectFresh();
      } else if (this.phase === "waiting") {
        void this.attempt();
      }
    });
    // Coming back online also restarts at once over a fresh socket: the
    // radio was gone, so whatever is open is a zombie by definition.
    this.stopWatchingNetwork?.();
    const network = this.deps.network ?? windowNetwork();
    this.stopWatchingNetwork = network.onOnline(() => {
      if (!this.visibility.isVisible()) {
        return;
      }
      if (this.phase === "waiting" || this.phase === "open" || this.phase === "attempting") {
        this.reconnectFresh();
      }
    });
    // The relay socket dying under an in-flight session re-enters
    // backoff: without this the peer waits on answers that can never
    // arrive. Under an open session the direct channel runs without the
    // relay, so the socket reopens quietly in the background instead.
    this.stopWatchingRelay?.();
    this.stopWatchingRelay = this.deps.relay.onClose((ev) => {
      if (ev.code === SESSION_EXPIRED_CLOSE_CODE) {
        return;
      }
      if (this.phase === "attempting") {
        this.beginWait();
      } else if (this.phase === "open") {
        this.ensureRelayOpen();
      }
    });
    void this.attempt();
  }

  retryNow(): void {
    if (this.phase !== "failed") {
      return;
    }
    this.failures = 0;
    void this.attempt();
  }

  get connected(): boolean {
    return this.phase === "open";
  }

  // Session-layer frames to the host. False while reconnecting or failed.
  send(data: string): boolean {
    if (this.phase !== "open" || !this.peer) {
      return false;
    }
    return this.peer.send(data);
  }

  stop(): void {
    // The host session is over or the host is changing: credentials cached
    // for it must not leak into the next one.
    clearTurnCache();
    // Invalidate every in-flight attempt so its late settlement stays silent.
    this.attemptId += 1;
    this.hiddenAt = 0;
    this.clearTimers();
    this.stopWatchingVisibility?.();
    this.stopWatchingVisibility = null;
    this.stopWatchingRelay?.();
    this.stopWatchingRelay = null;
    this.stopWatchingNetwork?.();
    this.stopWatchingNetwork = null;
    this.unsubscribePeer?.();
    this.unsubscribePeer = null;
    this.peer?.close();
    this.peer = null;
    this.phase = "idle";
  }

  // Drop everything and start over at once on a fresh relay socket,
  // with the backoff reset. The phase check after close() covers a sync
  // stop (a 4401 close handled elsewhere stops the manager outright).
  private reconnectFresh(): void {
    this.failures = 0;
    this.clearTimers();
    this.attemptId += 1;
    this.phase = "waiting";
    this.deps.relay.close();
    if (this.phase !== "waiting") {
      return;
    }
    void this.attempt();
  }

  private async attempt(): Promise<void> {
    if (this.phase === "attempting" || this.phase === "open") {
      return;
    }
    const id = this.attemptId + 1;
    this.attemptId = id;
    this.clearTimers();
    this.phase = "attempting";
    this.emit("connecting");
    // Either phase below can hang forever with no close and no answer.
    // The deadline re-enters backoff so one stalled attempt never parks
    // the manager until the user kills the page.
    this.attemptTimer = setTimeout(() => {
      this.attemptTimer = null;
      if (id !== this.attemptId) {
        return;
      }
      if (this.phase === "attempting") {
        if (!this.failTurnCap(this.peer)) {
          this.beginWait();
        }
      }
    }, ATTEMPT_TIMEOUT_MS);
    try {
      await this.deps.relay.connect();
    } catch {
      if (id !== this.attemptId) {
        return;
      }
      this.beginWait();
      return;
    }
    if (id !== this.attemptId || this.phase !== "attempting") {
      return;
    }
    const createPeer = this.deps.createPeer ?? ((peerDeps) => new HostPeer(peerDeps));
    const peer = createPeer({
      relay: this.deps.relay,
      host: this.deps.host,
      device: this.deps.device,
      fetchTurn: this.deps.fetchTurn,
      createConnection: this.deps.createConnection,
    });
    this.peer = peer;
    this.unsubscribePeer = peer.onEvent((ev) => this.onPeerEvent(ev));
    try {
      await peer.connect();
    } catch (err) {
      if (id !== this.attemptId || this.phase !== "attempting") {
        return;
      }
      const cap = peer.getTurnCapMessage?.() ?? null;
      if (cap !== null && err instanceof Error && err.message === cap) {
        this.failTurnCap(peer);
        return;
      }
      this.beginWait();
    }
  }

  private onPeerEvent(ev: PeerEvent): void {
    if (ev.type === "open") {
      if (this.phase !== "attempting") {
        return;
      }
      if (this.attemptTimer !== null) {
        clearTimeout(this.attemptTimer);
        this.attemptTimer = null;
      }
      this.phase = "open";
      this.failures = 0;
      this.emit("connected");
      return;
    }
    if (ev.type === "closed") {
      if (this.phase === "attempting" || this.phase === "open") {
        this.beginWait();
      }
      return;
    }
    if (ev.type === "restarts_exhausted") {
      if (this.phase === "attempting" && !this.failTurnCap(this.peer)) {
        this.beginWait(RESTART_EXHAUSTED_BACKOFF_SECONDS);
      }
      return;
    }
    if (ev.type === "failed") {
      if (this.phase === "attempting" || this.phase === "open") {
        this.clearTimers();
        this.phase = "failed";
        this.emit(`failed: ${ev.reason}`);
      }
      return;
    }
    if (ev.type === "ice") {
      this.onIceState(ev.state);
      return;
    }
    if (ev.type === "message" && this.phase === "open") {
      for (const handler of this.messageHandlers) {
        handler(ev.data);
      }
    }
  }

  private onIceState(state: string): void {
    if (this.phase !== "open" && this.phase !== "attempting") {
      return;
    }
    if (state === "failed") {
      this.beginWait();
      return;
    }
    if (state === "disconnected") {
      if (this.graceTimer !== null) {
        return;
      }
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        if (this.phase === "open" || this.phase === "attempting") {
          this.beginWait();
        }
      }, DISCONNECT_GRACE_MS);
      return;
    }
    if (state === "connected" || state === "completed") {
      if (this.graceTimer !== null) {
        clearTimeout(this.graceTimer);
        this.graceTimer = null;
      }
    }
  }

  private beginWait(schedule: readonly number[] = BACKOFF_SECONDS): void {
    if (this.phase !== "attempting" && this.phase !== "open") {
      return;
    }
    if (this.attemptTimer !== null) {
      clearTimeout(this.attemptTimer);
      this.attemptTimer = null;
    }
    this.detachPeer();
    this.phase = "waiting";
    const delay = schedule[Math.min(this.failures, schedule.length - 1)] ?? 30;
    this.failures += 1;
    let remaining = delay;
    this.emit(`retrying in ${remaining}s`);
    // Visibility is watched for the manager lifetime (see start): a
    // waiting attempt fires on return, an open session recycles after a
    // long hide. Nothing per-wait to install here.
    this.countdown = setInterval(() => {
      if (this.phase !== "waiting" || !this.visibility.isVisible()) {
        return;
      }
      remaining -= 1;
      if (remaining <= 0) {
        void this.attempt();
      } else {
        this.emit(`retrying in ${remaining}s`);
      }
    }, COUNTDOWN_TICK_MS);
  }

  private failTurnCap(peer: HostPeer | null): boolean {
    const cap = peer?.getTurnCapMessage?.() ?? null;
    if (cap === null) {
      return false;
    }
    this.clearTimers();
    this.phase = "failed";
    this.emit(`failed: ${cap}`);
    return true;
  }

  private detachPeer(): void {
    this.unsubscribePeer?.();
    this.unsubscribePeer = null;
    this.peer?.close();
    this.peer = null;
    if (this.graceTimer !== null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
  }

  private ensureRelayOpen(): void {
    if (this.relayReopening) {
      return;
    }
    this.relayReopening = true;
    let i = 0;
    const tryConnect = (): void => {
      if (this.phase !== "open") {
        this.relayReopening = false;
        return;
      }
      void this.deps.relay.connect().then(
        () => {
          this.relayReopening = false;
        },
        () => {
          if (this.phase !== "open") {
            this.relayReopening = false;
            return;
          }
          const delay = BACKOFF_SECONDS[Math.min(i, BACKOFF_SECONDS.length - 1)] ?? 30;
          i += 1;
          this.relayReopenTimer = setTimeout(() => {
            this.relayReopenTimer = null;
            tryConnect();
          }, delay * 1000);
        },
      );
    };
    tryConnect();
  }

  private clearTimers(): void {
    if (this.relayReopenTimer !== null) {
      clearTimeout(this.relayReopenTimer);
      this.relayReopenTimer = null;
    }
    this.relayReopening = false;
    if (this.countdown !== null) {
      clearInterval(this.countdown);
      this.countdown = null;
    }
    if (this.graceTimer !== null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    if (this.attemptTimer !== null) {
      clearTimeout(this.attemptTimer);
      this.attemptTimer = null;
    }
    this.detachPeer();
  }
}
