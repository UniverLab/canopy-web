// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUILD_ID,
  RELOADED_BUILD_KEY,
  VERSION_URL,
  createUpdateWatcher,
  hasUnsentDraft,
  shortBuildId,
  showUpdateNotice,
} from "../src/app-update.js";
import { clearComposer, onComposerChange, saveComposer } from "../src/builder-composer.js";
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
    expect(onNotice).not.toHaveBeenCalledWith(true);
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

    // After reload, if the browser still runs the old bundle and sees the same remote version,
    // it must not reload again.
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

    // A later, distinct build version reloads once.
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

  it("shows a notice and waits while a session is connected, then reloads once disconnected", async () => {
    let connected = true;
    const reload = vi.fn();
    const notices: boolean[] = [];
    const root = document.createElement("div");
    root.innerHTML = "<main></main>";
    document.body.appendChild(root);

    const watcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "build-v2" }) }),
      storage: memoryStorage(),
      isConnected: () => connected,
      hasUnsentText: () => false,
      onNotice: (show) => {
        notices.push(show);
        showUpdateNotice(root, show);
      },
      reload,
      isOnline: () => true,
    });

    expect(await watcher.check()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(watcher.updatePending).toBe(true);
    expect(notices).toEqual([true]);
    expect(root.querySelector("#update-notice")?.textContent).toContain("Update ready");

    connected = false;
    expect(watcher.tryApply()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(root.querySelector("#update-notice")).toBeNull();
  });

  it("shows a notice and waits while there is unsent composer text, then reloads once cleared", async () => {
    const reload = vi.fn();
    const notices: boolean[] = [];
    saveComposer({ text: "unsent prompt", raw: false });
    expect(hasUnsentDraft()).toBe(true);

    const watcher = createUpdateWatcher({
      currentBuild: "build-v1",
      fetchVersion: async () => ({ ok: true, json: async () => ({ build: "build-v2" }) }),
      storage: memoryStorage(),
      isConnected: () => false,
      hasUnsentText: () => hasUnsentDraft(),
      onNotice: (show) => notices.push(show),
      reload,
      isOnline: () => true,
    });
    const unsub = onComposerChange(() => watcher.tryApply());
    try {
      expect(await watcher.check()).toBe(true);
      expect(reload).not.toHaveBeenCalled();
      expect(notices).toEqual([true]);

      clearComposer();
      expect(hasUnsentDraft()).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(notices).toEqual([true, false]);
    } finally {
      unsub();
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
