// SPDX-License-Identifier: Apache-2.0
// The offline home surface: mounts the shared tactile hive from
// hive-loading.ts (never a duplicate animation or spinner) when the
// browser is offline or the connection fails with network unreachable,
// displays a quiet secondary monospace status line, and tears down cleanly
// on window online or live connection recovery.

import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import { loadOfflineShelf } from "./shelf-store.js";

export const OFFLINE_STATUS_CACHED = "offline · cached shelf available";
export const OFFLINE_STATUS_WAITING = "offline · waiting for network";

export interface OfflineHomeDeps {
  isOnline?: () => boolean;
  hasCachedShelf?: () => boolean;
  mountHive?: typeof mountHiveLoading;
  onOnline?: () => void;
  onOffline?: () => void;
}

/** Whether a ConnectionManager / shell state means the network is unreachable. */
export function isNetworkUnreachableState(state: string): boolean {
  if (state === "offline") {
    return true;
  }
  return /unreachable|could not reach/i.test(state);
}

/** The secondary monospace line for the offline hive stage. */
export function offlineStatusLine(hasCachedShelf?: () => boolean): string {
  const hasItems = hasCachedShelf ? hasCachedShelf() : loadOfflineShelf().items.length > 0;
  return hasItems ? OFFLINE_STATUS_CACHED : OFFLINE_STATUS_WAITING;
}

/** Owns the home offline hive mount across offline/online transitions. */
export class OfflineHome {
  private hive: HiveLoadingHandle | null = null;
  private pane: HTMLElement | null = null;
  private root: HTMLElement | null = null;
  private unreachable = false;
  private listening = false;
  private active = true;
  private readonly isOnline: () => boolean;
  private readonly hasCachedShelf: () => boolean;
  private readonly mountHive: typeof mountHiveLoading;
  private readonly onOnlineCb?: () => void;
  private readonly onOfflineCb?: () => void;

  constructor(deps: OfflineHomeDeps = {}) {
    this.isOnline = deps.isOnline ?? (() => globalThis.navigator?.onLine !== false);
    this.hasCachedShelf = deps.hasCachedShelf ?? (() => loadOfflineShelf().items.length > 0);
    this.mountHive = deps.mountHive ?? mountHiveLoading;
    this.onOnlineCb = deps.onOnline;
    this.onOfflineCb = deps.onOffline;
  }

  /** Attach to the shell root and listen for browser online/offline events. */
  attach(root: HTMLElement): void {
    this.root = root;
    if (!this.listening && typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
      this.listening = true;
    }
    this.sync();
  }

  /** Control whether the current route hosts the offline home hive. */
  setRouteActive(active: boolean): void {
    this.active = active;
    this.sync();
  }

  /** Track ConnectionManager / shell connection state transitions. */
  setConnectionState(state: string): void {
    if (state === "connected") {
      this.unreachable = false;
    } else if (isNetworkUnreachableState(state)) {
      this.unreachable = true;
    } else if (!state.startsWith("retrying") && state !== "connecting") {
      this.unreachable = false;
    }
    this.sync();
  }

  /** Reconcile the hive DOM mount with current online/unreachable state. */
  sync(): void {
    if (!this.root || !this.active) {
      this.drop();
      return;
    }
    const offline = !this.isOnline() || this.unreachable;
    if (!offline) {
      this.drop();
      return;
    }
    const pane =
      this.root.querySelector<HTMLElement>("#offline-hive") ??
      this.root.querySelector<HTMLElement>("main") ??
      this.root;
    const status = offlineStatusLine(this.hasCachedShelf);
    if (this.hive !== null && this.pane === pane && pane.isConnected) {
      this.hive.setStatus(status);
      return;
    }
    this.drop();
    this.pane = pane;
    this.hive = this.mountHive(pane, { initialStatus: status, mode: "offline" });
  }

  /** Tear down only the hive instance while keeping window listeners attached. */
  drop(): void {
    this.hive?.destroy();
    this.hive = null;
    this.pane = null;
  }

  /** Tear down the hive and detach window event listeners. */
  destroy(): void {
    this.drop();
    if (this.listening && typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
      this.listening = false;
    }
    this.root = null;
  }

  private readonly handleOnline = (): void => {
    this.unreachable = false;
    this.drop();
    this.onOnlineCb?.();
  };

  private readonly handleOffline = (): void => {
    this.sync();
    this.onOfflineCb?.();
  };
}
