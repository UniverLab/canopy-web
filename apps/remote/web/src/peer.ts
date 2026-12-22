// SPDX-License-Identifier: Apache-2.0
// WebRTC connection to one host: TURN fetch, signed offer/answer through the
// relay, trickled ICE, one ordered data channel. Single-use: the connection
// manager builds a fresh peer per attempt.

import { b64decode, importSpkiVerifyKey, signOffer, verifyAnswer } from "./crypto.js";
import type { DeviceKey } from "./crypto.js";
import type { RelayFrame, RelaySocket } from "./relay.js";
import type { HostRecord } from "./store.js";

export const DATA_CHANNEL_LABEL = "canopy-session-v1";

export type PeerConnectionFactory = (config: RTCConfiguration) => RTCPeerConnection;
export type TurnFetcher = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export function connectFailMessage(reason: string): string {
  if (reason === "unknown_device") {
    return "This browser is no longer paired";
  }
  if (reason === "stale") {
    return "Clock skew: check this device's time";
  }
  if (reason === "busy") {
    return "Too many devices connected";
  }
  if (reason === "forbidden") {
    return "This host is not shared with you";
  }
  return `Connection failed (${reason})`;
}

export type PeerEvent =
  | { type: "open" }
  | { type: "closed" }
  | { type: "failed"; reason: string }
  | { type: "message"; data: string }
  | { type: "ice"; state: string };

export interface PeerDeps {
  relay: RelaySocket;
  host: HostRecord;
  device: DeviceKey;
  fetchTurn?: TurnFetcher;
  createConnection?: PeerConnectionFactory;
  nowMs?: () => number;
}

interface AnswerBody {
  sdp: string;
  sig: string;
}

function asAnswer(body: unknown): AnswerBody | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { t, sdp, sig } = body as Record<string, unknown>;
  if (t !== "answer" || typeof sdp !== "string" || typeof sig !== "string") {
    return null;
  }
  return { sdp, sig };
}

// Shared with the guest peer: the trickle, refuse and farewell bodies are
// identical for both roles; only the offer and the answer differ.
export function asIceCandidate(body: unknown): RTCIceCandidateInit | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { t, candidate } = body as Record<string, unknown>;
  const raw = typeof candidate === "string" ? { candidate } : candidate;
  if (t !== "ice" || typeof raw !== "object" || raw === null) {
    return null;
  }
  const { candidate: line, sdpMid, sdpMLineIndex } = raw as Record<string, unknown>;
  if (typeof line !== "string") {
    return null;
  }
  return {
    candidate: line,
    sdpMid: typeof sdpMid === "string" ? sdpMid : null,
    sdpMLineIndex: typeof sdpMLineIndex === "number" ? sdpMLineIndex : null,
  };
}

export function asConnectFail(body: unknown): string | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { t, reason } = body as Record<string, unknown>;
  if (t !== "connect_fail" || typeof reason !== "string") {
    return null;
  }
  return reason;
}

export function isBye(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as Record<string, unknown>).t === "bye"
  );
}

// Backup ICE servers when /turn fails: one attempt, then this list, no retry.
// Mirrors the host fallback FALLBACK_STUN_URL in
// harness-canopy/src/remote/peer_ice.rs. Keep the URIs identical; if the host
// list ever changes, update this one literal.
export const FALLBACK_STUN_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

// How long the /turn fetch may hang before it counts as failed. A browser
// fetch on a dying radio can take minutes to settle; the attempt must not
// wait that long for ICE servers it can live without.
export const TURN_FETCH_TIMEOUT_MS = 10000;

function fetchTurnWithTimeout(fetchTurn: TurnFetcher): Promise<{ ok: boolean; json(): Promise<unknown> }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("/turn fetch timed out")), TURN_FETCH_TIMEOUT_MS);
  });
  return Promise.race([fetchTurn("/turn"), timeout]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer);
    }
  });
}

// Cached TURN credentials: the relay mints them valid for hours and states
// that lifetime as `ttl` in its answer. New connections reuse them while at
// least half of it remains, so a session on a TURN-bound network survives
// past the old quarter-hour expiry and reconnects stop spending an hourly
// grant each. Memory only, never disk or logs: sign-out, an ended session,
// or a change of account or host clears the map (see clearTurnCache).
interface TurnCacheEntry {
  servers: RTCIceServer[];
  fetchedAtMs: number;
  ttlS: number;
}

const turnCache = new Map<string, TurnCacheEntry>();
let turnCacheEpoch = 0;

/** Discard cached TURN credentials: sign-out, session end, account/host change. */
export function clearTurnCache(): void {
  turnCacheEpoch += 1;
  turnCache.clear();
}

function readTurnTtl(data: unknown): number | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const ttl = (data as { ttl?: unknown }).ttl;
  return typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0 ? ttl : null;
}

// Loads TURN credentials from the relay. Never throws: on any /turn failure
// (network error, non-2xx, malformed body) it warns and continues with the
// backup STUN servers so one failing endpoint never aborts the connection.
export async function loadIceServers(
  fetchTurn: TurnFetcher,
  options?: { cacheKey?: string; nowMs?: () => number },
): Promise<RTCIceServer[]> {
  const fallback = (): RTCIceServer[] => [...FALLBACK_STUN_ICE_SERVERS];
  const nowMs = options?.nowMs ?? (() => Date.now());
  const cacheKey = options?.cacheKey ?? "turn";
  const cached = turnCache.get(cacheKey);
  if (cached !== undefined) {
    const elapsed = nowMs() - cached.fetchedAtMs;
    if (elapsed >= 0 && elapsed <= (cached.ttlS * 1000) / 2) {
      return [...cached.servers];
    }
  }
  const epoch = turnCacheEpoch;
  let res: { ok: boolean; json(): Promise<unknown> };
  try {
    res = await fetchTurnWithTimeout(fetchTurn);
  } catch (err) {
    console.warn(
      `remote: /turn fetch failed (${err instanceof Error ? err.message : String(err)}); falling back to STUN`,
    );
    return fallback();
  }
  if (!res.ok) {
    console.warn("remote: /turn returned a non-2xx response; falling back to STUN");
    return fallback();
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch (err) {
    console.warn(
      `remote: /turn returned an unreadable body (${err instanceof Error ? err.message : String(err)}); falling back to STUN`,
    );
    return fallback();
  }
  const servers = Array.isArray(data)
    ? data
    : (data as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(servers)) {
    console.warn("remote: /turn returned a malformed body; falling back to STUN");
    return fallback();
  }
  if (servers.length === 0) {
    console.warn("remote: /turn returned no ICE servers; falling back to STUN");
    return fallback();
  }
  const ttl = readTurnTtl(data);
  if (epoch === turnCacheEpoch && ttl !== null) {
    turnCache.set(cacheKey, {
      servers: [...(servers as RTCIceServer[])],
      fetchedAtMs: nowMs(),
      ttlS: ttl,
    });
  }
  return servers as RTCIceServer[];
}

export class HostPeer {
  private readonly relay: RelaySocket;
  private readonly host: HostRecord;
  private readonly device: DeviceKey;
  private readonly fetchTurn: TurnFetcher;
  private readonly createConnection: PeerConnectionFactory;
  private readonly nowMs: () => number;
  private readonly handlers = new Set<(ev: PeerEvent) => void>();
  private readonly queuedCandidates: RTCIceCandidateInit[] = [];
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private unsubscribe: (() => void) | null = null;
  private hostKey: CryptoKey | null = null;
  private offerSig = "";
  private started = false;
  private state: "idle" | "starting" | "open" | "done" = "idle";
  private settleOpen: { resolve: () => void; reject: (err: Error) => void } | null = null;

  constructor(deps: PeerDeps) {
    this.relay = deps.relay;
    this.host = deps.host;
    this.device = deps.device;
    this.fetchTurn = deps.fetchTurn ?? ((url) => globalThis.fetch(url));
    this.createConnection = deps.createConnection ?? ((config) => new RTCPeerConnection(config));
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  onEvent(handler: (ev: PeerEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private emit(ev: PeerEvent): void {
    for (const handler of this.handlers) {
      handler(ev);
    }
  }

  private get target(): string {
    return `h:${this.host.host_id}`;
  }

  async connect(): Promise<void> {
    if (this.started) {
      throw new Error("Peer is already running");
    }
    this.started = true;
    this.state = "starting";
    try {
      const iceServers = await loadIceServers(this.fetchTurn, {
        cacheKey: `host:${this.host.host_id}`,
        nowMs: this.nowMs,
      });
      this.hostKey = await importSpkiVerifyKey(b64decode(this.host.host_spki));
      const pc = this.createConnection({ iceServers });
      this.pc = pc;
      const channel = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
      this.channel = channel;
      channel.onopen = () => {
        if (this.state !== "starting") {
          return;
        }
        this.state = "open";
        this.settleOpen?.resolve();
        this.settleOpen = null;
        this.emit({ type: "open" });
      };
      channel.onclose = () => this.remoteClosed();
      channel.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data === "string") {
          this.emit({ type: "message", data: ev.data });
        }
      };
      pc.onconnectionstatechange = () => {
        this.emit({ type: "ice", state: pc.connectionState });
      };
      pc.onicecandidate = (ev: RTCPeerConnectionIceEvent) => {
        if (ev.candidate) {
          this.relay.trySend(this.target, { t: "ice", candidate: ev.candidate.toJSON() });
        }
      };
      this.unsubscribe = this.relay.onFrame((frame: RelayFrame) => {
        if (frame.from === this.target) {
          void this.onHostFrame(frame.body);
        }
      });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      if (!sdp) {
        throw new Error("Could not create an offer");
      }
      const ts = String(Math.floor(this.nowMs() / 1000));
      this.offerSig = await signOffer(this.device.privateKey, this.host.host_id, ts, sdp);
      this.relay.send(this.target, {
        t: "offer",
        device_id: this.device.deviceId,
        ts,
        sdp,
        sig: this.offerSig,
      });
      await new Promise<void>((resolve, reject) => {
        this.settleOpen = { resolve, reject };
      });
    } catch (err) {
      this.teardown(true);
      throw err instanceof Error ? err : new Error("Connection failed");
    }
  }

  // Session-layer frames to the host. False when there is no open data
  // channel; the caller decides whether to retry or drop.
  send(data: string): boolean {
    if (this.state !== "open" || !this.channel || this.channel.readyState !== "open") {
      return false;
    }
    try {
      this.channel.send(data);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.state === "starting") {
      this.settleOpen?.reject(new Error("Connection closed"));
      this.settleOpen = null;
    }
    this.teardown(true);
  }

  private fail(reason: string): void {
    if (this.state === "done") {
      return;
    }
    this.settleOpen?.reject(new Error(reason));
    this.settleOpen = null;
    this.teardown(true);
    this.emit({ type: "failed", reason });
  }

  private remoteClosed(): void {
    if (this.state === "done") {
      return;
    }
    this.settleOpen?.reject(new Error("Connection closed before it opened"));
    this.settleOpen = null;
    this.teardown(false);
    this.emit({ type: "closed" });
  }

  private async onHostFrame(body: unknown): Promise<void> {
    if (this.state === "done" || this.state === "idle") {
      return;
    }
    const failReason = asConnectFail(body);
    if (failReason !== null) {
      this.fail(connectFailMessage(failReason));
      return;
    }
    if (isBye(body)) {
      this.remoteClosed();
      return;
    }
    const candidate = asIceCandidate(body);
    if (candidate !== null) {
      await this.addRemoteCandidate(candidate);
      return;
    }
    const answer = asAnswer(body);
    if (answer !== null) {
      await this.onAnswer(answer);
    }
  }

  private async onAnswer(answer: AnswerBody): Promise<void> {
    if (!this.pc || !this.hostKey || this.offerSig === "") {
      return;
    }
    if (this.pc.remoteDescription) {
      return;
    }
    const valid = await verifyAnswer(
      this.hostKey,
      this.device.deviceId,
      this.offerSig,
      answer.sdp,
      answer.sig,
    );
    if (!valid) {
      this.fail("Host identity check failed");
      return;
    }
    try {
      await this.pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    } catch {
      this.fail("Connection failed");
      return;
    }
    const queued = this.queuedCandidates.splice(0, this.queuedCandidates.length);
    for (const init of queued) {
      await this.addRemoteCandidate(init);
    }
  }

  private async addRemoteCandidate(init: RTCIceCandidateInit): Promise<void> {
    if (!this.pc || this.state === "done") {
      return;
    }
    if (!this.pc.remoteDescription) {
      this.queuedCandidates.push(init);
      return;
    }
    try {
      await this.pc.addIceCandidate(init);
    } catch {
      // A malformed candidate must not kill the connection.
    }
  }

  private teardown(sendBye: boolean): void {
    const first = this.state !== "done";
    this.state = "done";
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.channel) {
      this.channel.onopen = null;
      this.channel.onclose = null;
      this.channel.onmessage = null;
      try {
        this.channel.close();
      } catch {
        // Already closed.
      }
      this.channel = null;
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.onicecandidate = null;
      try {
        this.pc.close();
      } catch {
        // Already closed.
      }
      this.pc = null;
    }
    if (sendBye && first && this.offerSig !== "") {
      this.relay.trySend(this.target, { t: "bye" });
    }
  }
}
