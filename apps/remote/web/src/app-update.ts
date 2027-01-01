// SPDX-License-Identifier: Apache-2.0
// Build identity and safe auto-update watcher: checks /version.json
// (no-store) on foreground return or connection failure, reloads once per
// version when idle (no connected session and no unsent composer draft),
// or shows an overlay notice until those conditions clear.

import { loadComposer } from "./builder-composer.js";
import type { ComposerStorage } from "./builder-composer.js";
import { documentVisibility } from "./reconnect.js";
import type { Visibility } from "./reconnect.js";

declare const __CANOPY_BUILD_ID__: string | undefined;

export const BUILD_ID: string =
  typeof __CANOPY_BUILD_ID__ === "string" && __CANOPY_BUILD_ID__ !== ""
    ? __CANOPY_BUILD_ID__
    : "dev";

export const VERSION_URL = "/version.json";
export const RELOADED_BUILD_KEY = "canopy.reloaded";

export type UpdateNoticeReason = "session" | "draft";

export const UPDATE_NOTICE_TEXT: Record<UpdateNoticeReason, string> = {
  session: "Update ready. The app reloads when you leave the session.",
  draft: "Update ready. Send or clear your text to reload.",
};

export function shortBuildId(id: string = BUILD_ID): string {
  return id.slice(0, 7);
}

export function hasUnsentDraft(storage?: ComposerStorage | null): boolean {
  return loadComposer(storage).text.trim() !== "";
}

export function showUpdateNotice(root: HTMLElement, reason: UpdateNoticeReason | null): void {
  const existing = root.querySelector("#update-notice");
  if (reason === null) {
    existing?.remove();
    return;
  }
  const text = UPDATE_NOTICE_TEXT[reason];
  if (existing) {
    existing.textContent = text;
    return;
  }
  const el = document.createElement("p");
  el.className = "update-banner";
  el.id = "update-notice";
  el.setAttribute("role", "status");
  el.textContent = text;
  root.append(el);
}

export type VersionFetcher = (
  url: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export interface UpdateWatcherDeps {
  currentBuild?: string;
  fetchVersion?: VersionFetcher;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  isConnected: () => boolean;
  hasUnsentText: () => boolean;
  onNotice?: (reason: UpdateNoticeReason | null) => void;
  reload?: () => void;
  visibility?: Visibility;
  isOnline?: () => boolean;
}

export interface UpdateWatcherHandle {
  readonly updatePending: boolean;
  start(): void;
  stop(): void;
  check(): Promise<boolean>;
  tryApply(): boolean;
  onConnectionState(state: string): void;
}

function isFailureState(state: string): boolean {
  return state.startsWith("retrying") || state.startsWith("failed:");
}

export function createUpdateWatcher(deps: UpdateWatcherDeps): UpdateWatcherHandle {
  const vis = deps.visibility ?? documentVisibility();
  const build = deps.currentBuild ?? BUILD_ID;
  let store = deps.storage;
  if (store === undefined) {
    try {
      store = globalThis.localStorage ?? null;
    } catch {
      store = null;
    }
  }
  let pending: string | null = null;
  let checking = false;
  let reloaded = false;
  let inFailure = false;
  let stopVis: (() => void) | null = null;

  const isOffline = (): boolean => (deps.isOnline ? !deps.isOnline() : navigator.onLine === false);

  const tryApply = (): boolean => {
    if (reloaded || !pending || isOffline()) {
      return false;
    }
    const reason: UpdateNoticeReason | null = deps.isConnected()
      ? "session"
      : deps.hasUnsentText()
        ? "draft"
        : null;
    if (reason !== null) {
      deps.onNotice?.(reason);
      return false;
    }
    const target = pending;
    reloaded = true;
    pending = null;
    try {
      store?.setItem(RELOADED_BUILD_KEY, target);
    } catch {
      // Storage denied: in-memory flag prevents repeat reloads.
    }
    deps.onNotice?.(null);
    (deps.reload ?? (() => globalThis.location?.reload()))();
    return true;
  };

  const check = async (): Promise<boolean> => {
    if (reloaded || checking || !build || isOffline()) {
      return pending !== null && !reloaded;
    }
    checking = true;
    try {
      const res = await (deps.fetchVersion ?? fetch)(VERSION_URL, { cache: "no-store" });
      if (!res.ok) {
        return false;
      }
      const remote = ((await res.json()) as { build?: string } | null)?.build?.trim() ?? "";
      let seen: string | null = null;
      try {
        seen = store?.getItem(RELOADED_BUILD_KEY) ?? null;
      } catch {
        // Ignore storage read errors.
      }
      if (!remote || remote === build || seen === remote) {
        return false;
      }
      pending = remote;
      tryApply();
      return true;
    } catch {
      return false;
    } finally {
      checking = false;
    }
  };

  const onConnectionState = (state: string): void => {
    if (state === "connected") {
      inFailure = false;
      return;
    }
    if (isFailureState(state)) {
      if (!inFailure) {
        inFailure = true;
        void check();
      } else {
        tryApply();
      }
      return;
    }
    inFailure = false;
    tryApply();
  };

  const stop = (): void => {
    stopVis?.();
    stopVis = null;
  };

  return {
    get updatePending(): boolean {
      return pending !== null && !reloaded;
    },
    start(): void {
      stop();
      stopVis = vis.onChange(() => {
        if (vis.isVisible()) {
          void check();
        }
      });
    },
    stop,
    check,
    tryApply,
    onConnectionState,
  };
}
