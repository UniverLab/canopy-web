// SPDX-License-Identifier: Apache-2.0
// Offline home view: mounts the shared tactile hive from hive-loading.ts
// under mode "offline" with a quiet secondary monospace status line when
// navigator.onLine is false or connection state reports network unreachable,
// tears down cleanly via destroy() on window online, and never renders a
// spinner or duplicates the hive animation.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import {
  CONNECTING_STATUS,
  OFFLINE_STATUS_CACHED,
  OFFLINE_STATUS_WAITING,
  OfflineHome,
} from "../src/offline-home.js";
import { SessionStore } from "../src/sessions.js";
import { saveOfflineShelf } from "../src/shelf-store.js";
import type { ShelfItem } from "../src/protocol.js";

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

function sampleItem(id = "f1"): ShelfItem {
  return {
    file_id: id,
    session_id: "s1",
    name: "notes.txt",
    mime: "text/plain",
    size: 256,
    caption: "cached note",
    from: "muse",
    created_at: 1_793_100_000_000,
  };
}

function setOnlineFlag(online: boolean): void {
  Object.defineProperty(globalThis.navigator, "onLine", {
    value: online,
    configurable: true,
  });
}

describe("OfflineHome", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    root = document.createElement("div");
    document.body.appendChild(root);
    setOnlineFlag(true);
  });

  afterEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
    setOnlineFlag(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("mounts mountHiveLoading with mode offline and waiting status when cache is empty", () => {
    setOnlineFlag(false);
    const offlineHome = new OfflineHome();
    offlineHome.attach(root);

    const hive = root.querySelector(".hive-loading");
    expect(hive).not.toBeNull();
    expect(hive?.getAttribute("data-mode")).toBe("offline");
    expect(hive?.querySelector(".hive-status")?.textContent).toBe(OFFLINE_STATUS_WAITING);
    expect(hive?.querySelector('[role="status"]')?.textContent).toBe(OFFLINE_STATUS_WAITING);
    expect(root.querySelector('[role="progressbar"], .spinner')).toBeNull();
    expect(root.textContent).not.toMatch(/spinner|attaching/i);

    offlineHome.destroy();
  });

  it("shows cached shelf available status when offline shelf items exist", () => {
    saveOfflineShelf([sampleItem()], new Map([["f1", "hello"]]));
    setOnlineFlag(false);
    const offlineHome = new OfflineHome();
    offlineHome.attach(root);

    const status = root.querySelector(".hive-loading[data-mode='offline'] .hive-status");
    expect(status?.textContent).toBe(OFFLINE_STATUS_CACHED);

    offlineHome.destroy();
  });

  it("destroys the offline hive cleanly when window online fires", () => {
    setOnlineFlag(false);
    const destroySpy = vi.fn();
    const setStatusSpy = vi.fn();
    const offlineHome = new OfflineHome({
      mountHive: (host, opts) => {
        const el = document.createElement("div");
        el.className = "hive-loading";
        el.dataset.mode = opts.mode;
        host.appendChild(el);
        return {
          setStatus: setStatusSpy,
          setFill: () => undefined,
          stall: () => undefined,
          dissolve: () => {},
          destroy: () => {
            destroySpy();
            el.remove();
          },
        };
      },
    });
    offlineHome.attach(root);
    expect(root.querySelector(".hive-loading[data-mode='offline']")).not.toBeNull();

    setOnlineFlag(true);
    window.dispatchEvent(new Event("online"));

    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".hive-loading")).toBeNull();
    offlineHome.destroy();
  });

  it("mounts when connection state reports network unreachable and drops on connected", () => {
    setOnlineFlag(true);
    const offlineHome = new OfflineHome();
    offlineHome.attach(root);
    expect(root.querySelector(".hive-loading")).toBeNull();

    offlineHome.setConnectionState("failed: Could not reach the relay");
    expect(root.querySelector(".hive-loading[data-mode='offline']")).not.toBeNull();

    offlineHome.setConnectionState("connected");
    expect(root.querySelector(".hive-loading")).toBeNull();
    offlineHome.destroy();
  });

  it("integrates with createShell on the sessions home route", () => {
    saveOfflineShelf([sampleItem()]);
    setOnlineFlag(false);
    const sessions = new SessionStore();
    const shell = createShell(root, sessions, CALLBACKS);
    shell.setLogin("alice");
    shell.setHostLabel("desk");
    shell.showSessions();

    const hive = root.querySelector("#offline-hive .hive-loading");
    expect(hive).not.toBeNull();
    expect(hive?.getAttribute("data-mode")).toBe("offline");
    expect(hive?.querySelector(".hive-status")?.textContent).toBe(OFFLINE_STATUS_CACHED);
    expect(root.querySelector('[role="progressbar"], .spinner')).toBeNull();

    setOnlineFlag(true);
    window.dispatchEvent(new Event("online"));
    expect(root.querySelector(".hive-loading")).toBeNull();

    shell.dispose();
  });

  it("mounts offline hive when window offline fires after starting online", () => {
    setOnlineFlag(true);
    const offlineHome = new OfflineHome();
    offlineHome.attach(root);
    expect(root.querySelector(".hive-loading")).toBeNull();

    setOnlineFlag(false);
    window.dispatchEvent(new Event("offline"));

    const hive = root.querySelector(".hive-loading[data-mode='offline']");
    expect(hive).not.toBeNull();
    expect(hive?.querySelector(".hive-status")?.textContent).toBe(OFFLINE_STATUS_WAITING);

    setOnlineFlag(true);
    window.dispatchEvent(new Event("online"));
    expect(root.querySelector(".hive-loading")).toBeNull();
    offlineHome.destroy();
  });
});

describe("offline Files tab on the connecting stage", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    localStorage.clear();
    root = document.createElement("div");
    document.body.appendChild(root);
    setOnlineFlag(true);
  });

  afterEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
    setOnlineFlag(true);
  });

  function openStage(): ReturnType<typeof createShell> {
    const shell = createShell(root, new SessionStore(), CALLBACKS);
    shell.setLogin("alice");
    shell.setHostLabel("desk");
    shell.showSessions();
    return shell;
  }

  it("shows the hive and one Files tab offline with cached files, and no session tabs", () => {
    saveOfflineShelf([sampleItem()]);
    setOnlineFlag(false);
    const shell = openStage();

    expect(root.querySelector("#offline-hive .hive-loading[data-mode='offline']")).not.toBeNull();
    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();
    expect(root.querySelector('[data-tab="sessions"]')).toBeNull();
    expect(root.querySelector('[data-tab="graphs"]')).toBeNull();
    shell.dispose();
  });

  it("shows no tab offline without cached files", () => {
    setOnlineFlag(false);
    const shell = openStage();

    expect(root.querySelector(".hive-loading[data-mode='offline']")).not.toBeNull();
    expect(root.querySelector("[data-tab]")).toBeNull();
    shell.dispose();
  });

  it("adds the Files tab on connecting to offline, keeping the same hive element", () => {
    saveOfflineShelf([sampleItem()]);
    const shell = openStage();
    const hive = root.querySelector("#offline-hive .hive-loading");
    expect(hive).not.toBeNull();
    expect(root.querySelector('[data-tab="files"]')).toBeNull();

    setOnlineFlag(false);
    window.dispatchEvent(new Event("offline"));

    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();
    expect(root.querySelectorAll(".hive-loading")).toHaveLength(1);
    expect(root.querySelector("#offline-hive .hive-loading")).toBe(hive);
    shell.dispose();
  });

  it("removes the Files tab and shows the hive again on offline back to connecting", () => {
    saveOfflineShelf([sampleItem()]);
    setOnlineFlag(false);
    const shell = openStage();
    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();

    setOnlineFlag(true);
    shell.setConnectionState("connecting");

    expect(root.querySelector('[data-tab="files"]')).toBeNull();
    const hive = root.querySelector("#offline-hive .hive-loading");
    expect(hive).not.toBeNull();
    expect(hive?.querySelector(".hive-status")?.textContent).toBe(CONNECTING_STATUS);
    shell.dispose();
  });
});
