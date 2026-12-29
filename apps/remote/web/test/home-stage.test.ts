// SPDX-License-Identifier: Apache-2.0
// The home's connecting stage: until the first session list arrives (and
// none is shown) one hive takes the area below the header, with "Connecting
// to the host…" as its status line and no tabs or New session button. Going
// offline only changes that line; the first list fades the stage out and
// brings the tabs in. The hive is never duplicated and never left running.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import { CONNECTING_STATUS, OFFLINE_STATUS_WAITING, OfflineHome } from "../src/offline-home.js";
import { SessionStore } from "../src/sessions.js";
import type { HiveLoadingHandle, HiveLoadingOptions } from "../src/hive-loading.js";

const CALLBACKS: ShellCallbacks = {
  onPair: () => {},
  onConnect: () => {},
  onDisconnect: () => {},
  onRetry: () => {},
  onPairAgain: () => {},
  onOpenSession: () => {},
  onLeaveSession: () => {},
  onSignOut: () => {},
  onForgetDevice: () => {},
  onKeyPress: () => {},
  onTerminalInput: () => {},
  onControlSize: () => {},
  onReleaseSize: () => {},
  onKill: () => true,
  onSpawn: () => true,
  onCompose: () => true,
  onSendDraft: () => true,
  onSendTyped: () => true,
  onSchedule: () => true,
  onScheduledList: () => true,
  onScheduledCancel: () => true,
  onGraphsRequest: () => {},
  onWatchGraph: () => {},
  onUnwatchGraph: () => {},
  onGraphControl: () => true,
};

function setOnlineFlag(online: boolean): void {
  Object.defineProperty(globalThis.navigator, "onLine", { value: online, configurable: true });
}

function fakeHive(): HiveLoadingHandle & { status: string } {
  const handle = {
    status: "",
    setStatus: vi.fn((detail: string) => {
      handle.status = detail;
    }),
    setFill: vi.fn(),
    stall: vi.fn(),
    dissolve: vi.fn(),
    destroy: vi.fn(),
  };
  return handle;
}

describe("OfflineHome connecting stage", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    document.body.appendChild(root);
    setOnlineFlag(true);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    setOnlineFlag(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("mounts one connecting hive with the connecting line while no list has arrived", () => {
    const mountHive = vi.fn<(pane: HTMLElement, opts: HiveLoadingOptions) => HiveLoadingHandle>(() => fakeHive());
    const offlineHome = new OfflineHome({ isConnecting: () => true, mountHive });
    offlineHome.attach(root);

    expect(mountHive).toHaveBeenCalledTimes(1);
    expect(mountHive.mock.calls[0]?.[1]).toMatchObject({ mode: "connecting", initialStatus: CONNECTING_STATUS });
    offlineHome.destroy();
  });

  it("keeps the same hive when the connection drops: only the status line changes", () => {
    let connecting = true;
    const handle = fakeHive();
    const mountHive = vi.fn<(pane: HTMLElement, opts: HiveLoadingOptions) => HiveLoadingHandle>(() => handle);
    const offlineHome = new OfflineHome({ isConnecting: () => connecting, mountHive });
    offlineHome.attach(root);

    setOnlineFlag(false);
    window.dispatchEvent(new Event("offline"));

    expect(mountHive).toHaveBeenCalledTimes(1);
    expect(handle.setStatus).toHaveBeenLastCalledWith(OFFLINE_STATUS_WAITING);
    expect(handle.destroy).not.toHaveBeenCalled();
    connecting = false;
    offlineHome.destroy();
  });

  it("release() fades the stage out without destroying it at once", () => {
    const handle = fakeHive();
    const offlineHome = new OfflineHome({ isConnecting: () => true, mountHive: () => handle });
    offlineHome.attach(root);

    offlineHome.release();
    expect(handle.dissolve).toHaveBeenCalledTimes(1);
    expect(handle.destroy).not.toHaveBeenCalled();
    offlineHome.destroy();
  });
});

describe("home connecting stage in the shell", () => {
  let root: HTMLDivElement;
  // The stage asserts the phone's three-tab home, so pin the phone
  // layout: the runner's viewport otherwise reports a desktop match.
  let realMatchMedia: typeof globalThis.matchMedia;

  beforeEach(() => {
    vi.useFakeTimers();
    realMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof globalThis.matchMedia;
    root = document.createElement("div");
    document.body.appendChild(root);
    setOnlineFlag(true);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    setOnlineFlag(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.matchMedia = realMatchMedia;
  });

  it("shows one hive and no tabs until the first list, then the tabs in one step", () => {
    const sessions = new SessionStore();
    const shell = createShell(root, sessions, CALLBACKS);
    shell.setLogin("alice");
    shell.setHostLabel("desk");
    shell.showSessions();

    const stage = root.querySelector("#offline-hive.home-stage");
    expect(stage).not.toBeNull();
    expect(stage?.querySelectorAll(".hive-loading")).toHaveLength(1);
    expect(stage?.querySelector('.hive-status[role="status"], [role="status"]')?.textContent).toBe(CONNECTING_STATUS);
    expect(root.querySelector(".tab-switch")).toBeNull();
    expect(root.querySelector("#session-new")).toBeNull();

    sessions.replace([]);

    expect(root.querySelector("#offline-hive.home-stage")).toBeNull();
    expect(root.querySelector(".tab-switch")).not.toBeNull();
    expect(root.querySelector("#session-new")).not.toBeNull();
    // The faded stage leaves nothing running once its fade has ended.
    vi.advanceTimersByTime(5000);
    expect(document.querySelectorAll(".hive-loading")).toHaveLength(0);
    shell.dispose();
  });
});
