// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import {
  BUILD_ID,
  RELOADED_BUILD_KEY,
  UPDATE_NOTICE_TEXT,
  VERSION_URL,
  createUpdateWatcher,
  hasUnsentDraft,
  shortBuildId,
  showUpdateNotice,
} from "../src/app-update.js";
import type { UpdateNoticeReason } from "../src/app-update.js";
import { clearComposer, onComposerChange, saveComposer } from "../src/builder-composer.js";
import { SessionStore } from "../src/sessions.js";
import { renderSettings } from "../src/settings-view.js";
import { createVisibilityHarness } from "./fakes.js";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function emptyShellCallbacks(): ShellCallbacks {
  return {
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
}

describe("UpdateWatcher", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("checks /version.json with no-store on visibilitychange->visible and reloads when idle", async () => {
    const vis = createVisibilityHarness(false);
    const storage = memoryStorage();
    const reload = vi.fn();
    const onNotice = vi.fn();
    const fetchVersion = vi.fn(async () => ({
      ok: true,
      json: async () => ({ build: "bbbbbbb1234567" }),
    }));
    const watcher = createUpdateWatcher({
      currentBuild: "aaaaaaa1234567",
      fetchVersion,
      storage,
      isConnected: () => false,
      hasUnsentText: () => false,
      onNotice,
      reload,
      visibility: vis.visibility,
      isOnline: () => true,
    });
    watcher.start();
    vis.setVisible(true);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(fetchVersion).toHaveBeenCalledWith(VERSION_URL, { cache: "no-store" });
    expect(storage.map.get(RELOADED_BUILD_KEY)).toBe("bbbbbbb1234567");
    expect(onNotice).not.toHaveBeenCalledWith("session");
    expect(onNotice).not.toHaveBeenCalledWith("draft");
    watcher.stop();
  });

  it("does nothing when deployed build matches running build", async () => {
    const reload = vi.fn();
    const onNotice = vi.fn();
    const watcher = createUpdateWatcher({
      currentBuild: "aaaaaaa1234567",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "aaaaaaa1234567" }) }),
      storage: memoryStorage(),
      isConnected: () => false,
      hasUnsentText: () => false,
      onNotice,
      reload,
      isOnline: () => true,
    });
    expect(await watcher.check()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("reloads only once per version and never loops when the same version is seen again", async () => {
    const storage = memoryStorage();
    const reload1 = vi.fn();
    const first = createUpdateWatcher({
      currentBuild: "old-build-0001",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "new-build-0002" }) }),
      storage,
      isConnected: () => false,
      hasUnsentText: () => false,
      reload: reload1,
      isOnline: () => true,
    });
    expect(await first.check()).toBe(true);
    expect(reload1).toHaveBeenCalledTimes(1);

    const reload2 = vi.fn();
    const second = createUpdateWatcher({
      currentBuild: "old-build-0001",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "new-build-0002" }) }),
      storage,
      isConnected: () => false,
      hasUnsentText: () => false,
      reload: reload2,
      isOnline: () => true,
    });
    expect(await second.check()).toBe(false);
    expect(reload2).not.toHaveBeenCalled();

    const reload3 = vi.fn();
    const third = createUpdateWatcher({
      currentBuild: "old-build-0001",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "new-build-0003" }) }),
      storage,
      isConnected: () => false,
      hasUnsentText: () => false,
      reload: reload3,
      isOnline: () => true,
    });
    expect(await third.check()).toBe(true);
    expect(reload3).toHaveBeenCalledTimes(1);
  });

  it("shows the session notice and waits while connected, then reloads once disconnected", async () => {
    let connected = true;
    const reload = vi.fn();
    const notices: (UpdateNoticeReason | null)[] = [];
    const root = document.createElement("div");
    root.innerHTML = "<main></main>";
    document.body.appendChild(root);

    const watcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "build-v2" }) }),
      storage: memoryStorage(),
      isConnected: () => connected,
      hasUnsentText: () => false,
      onNotice: (reason) => {
        notices.push(reason);
        showUpdateNotice(root, reason);
      },
      reload,
      isOnline: () => true,
    });

    expect(await watcher.check()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(watcher.updatePending).toBe(true);
    expect(notices).toEqual(["session"]);
    const banner = root.querySelector("#update-notice");
    expect(banner?.className).toBe("update-banner");
    expect(banner?.textContent).toBe(UPDATE_NOTICE_TEXT.session);
    expect(banner?.textContent).toBe("Update ready. The app reloads when you leave the session.");

    connected = false;
    expect(watcher.tryApply()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(root.querySelector("#update-notice")).toBeNull();
  });

  it("shows the draft notice and waits while there is unsent composer text, then reloads once cleared", async () => {
    const reload = vi.fn();
    const notices: (UpdateNoticeReason | null)[] = [];
    const root = document.createElement("div");
    document.body.appendChild(root);
    saveComposer({ text: "unsent prompt", raw: false });
    expect(hasUnsentDraft()).toBe(true);

    const watcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "build-v2" }) }),
      storage: memoryStorage(),
      isConnected: () => false,
      hasUnsentText: () => hasUnsentDraft(),
      onNotice: (reason) => {
        notices.push(reason);
        showUpdateNotice(root, reason);
      },
      reload,
      isOnline: () => true,
    });
    const unsub = onComposerChange(() => watcher.tryApply());
    try {
      expect(await watcher.check()).toBe(true);
      expect(reload).not.toHaveBeenCalled();
      expect(notices).toEqual(["draft"]);
      expect(root.querySelector("#update-notice")?.textContent).toBe(
        "Update ready. Send or clear your text to reload.",
      );

      clearComposer();
      expect(hasUnsentDraft()).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(notices).toEqual(["draft", null]);
      expect(root.querySelector("#update-notice")).toBeNull();
    } finally {
      unsub();
    }
  });

  it("keeps exactly one connection banner, one update notice, and one fetch across 5 retrying ticks", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const sessions = new SessionStore();
    sessions.replace([]);
    const shell = createShell(root, sessions, emptyShellCallbacks());
    try {
      shell.setHostLabel("desk");
      shell.showSessions();
      saveComposer({ text: "unsent prompt", raw: false });

      const reload = vi.fn();
      const fetchVersion = vi.fn(async () => ({
        ok: true,
        json: async () => ({ build: "build-v2" }),
      }));
      const watcher = createUpdateWatcher({
        currentBuild: "build-v1",
        fetchVersion,
        storage: memoryStorage(),
        isConnected: () => false,
        hasUnsentText: () => hasUnsentDraft(),
        onNotice: (reason) => showUpdateNotice(root, reason),
        reload,
        isOnline: () => true,
      });

      for (const sec of [5, 4, 3, 2, 1]) {
        const state = `retrying in ${sec}s`;
        shell.setConnectionState(state);
        watcher.onConnectionState(state);
        await vi.waitFor(() => expect(fetchVersion).toHaveBeenCalledTimes(1));
      }
      await vi.waitFor(() => expect(root.querySelectorAll(".update-banner")).toHaveLength(1));

      expect(fetchVersion).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(root.querySelectorAll(".conn-banner")).toHaveLength(1);
      expect(root.querySelectorAll(".update-banner")).toHaveLength(1);
      expect(root.querySelector("#update-notice")?.textContent).toBe(
        "Update ready. Send or clear your text to reload.",
      );
      expect(root.querySelector(".conn-banner")?.textContent).toContain("retrying in 1s");
    } finally {
      shell.dispose();
    }
  });

  it("does nothing silently when offline or when fetch fails", async () => {
    const reload = vi.fn();
    const onNotice = vi.fn();
    const fetchVersion = vi.fn(async () => {
      throw new Error("network down");
    });

    const offlineWatcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion,
      storage: memoryStorage(),
      isConnected: () => false,
      hasUnsentText: () => false,
      onNotice,
      reload,
      isOnline: () => false,
    });
    expect(await offlineWatcher.check()).toBe(false);
    expect(fetchVersion).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();

    const errorWatcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion,
      storage: memoryStorage(),
      isConnected: () => false,
      hasUnsentText: () => false,
      onNotice,
      reload,
      isOnline: () => true,
    });
    expect(await errorWatcher.check()).toBe(false);
    expect(fetchVersion).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("does not reload while offline even when an update was already pending", async () => {
    let connected = true;
    let online = true;
    const reload = vi.fn();
    const storage = memoryStorage();
    const watcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "build-v2" }) }),
      storage,
      isConnected: () => connected,
      hasUnsentText: () => false,
      reload,
      isOnline: () => online,
    });
    expect(await watcher.check()).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    online = false;
    connected = false;
    expect(watcher.tryApply()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.map.has(RELOADED_BUILD_KEY)).toBe(false);

    online = true;
    expect(watcher.tryApply()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.map.get(RELOADED_BUILD_KEY)).toBe("build-v2");
  });
});

describe("build id in Settings", () => {
  it("shortens build ids to the first 7 characters and renders it in Settings", () => {
    expect(shortBuildId("abcdef1234567890")).toBe("abcdef1");
    expect(shortBuildId(BUILD_ID)).toBe(BUILD_ID.slice(0, 7));
    const html = renderSettings({
      login: "octo",
      hostName: "demo",
      presence: "online",
      push: null,
      canInstall: false,
      buildId: "1234567890abcdef",
    });
    expect(html).toContain("Remote app v");
    expect(html).toContain("(1234567)");
    expect(html).not.toContain("12345678");
  });
});
