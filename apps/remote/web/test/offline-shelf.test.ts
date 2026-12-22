// SPDX-License-Identifier: Apache-2.0
// Bounded localStorage offline shelf persistence: round-trip hydration,
// 128 KiB item / binary / token filtering, strict 1 MiB FIFO eviction,
// QuotaExceededError preservation without wiping unrelated keys, and
// reconnect reconciliation without overwriting prompt drafts.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRAFT_STORAGE_KEY, loadDraft, saveDraft } from "../src/draft.js";
import type { PromptDraft, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore } from "../src/sessions.js";
import {
  MAX_OFFLINE_SHELF_BYTES,
  OFFLINE_ITEM_BYTES,
  OFFLINE_KEY,
  loadOfflineShelf,
  saveOfflineShelf,
} from "../src/shelf-store.js";
import type { OfflineStorage } from "../src/shelf-store.js";

function makeItem(id: string, overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: id,
    session_id: "s1",
    name: `${id}.txt`,
    mime: "text/plain",
    size: 1024,
    caption: `caption ${id}`,
    from: "muse",
    created_at: 1_793_100_000_000,
    ...overrides,
  };
}

function makeMemoryStorage(initial: Record<string, string> = {}): OfflineStorage & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("offline shelf persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
  });

  it("round-trips lightweight metadata, UTF-8 text previews, and prompt draft", () => {
    const store = makeMemoryStorage();
    const item = makeItem("f1", { created_at: 2000 });
    const draft: PromptDraft = {
      sections: [{ title: "instruction", content: "Keep this offline draft" }],
      skills: ["tdd"],
      project: "demo",
    };

    const ok = saveOfflineShelf([item], new Map([["f1", "hello utf8 ✓"]]), draft, store);
    expect(ok).toBe(true);
    expect(store.data.has(OFFLINE_KEY)).toBe(true);

    const hydrated = loadOfflineShelf(store);
    expect(hydrated.items).toEqual([item]);
    expect(hydrated.previews.get("f1")).toBe("hello utf8 ✓");
    expect(hydrated.draft).toEqual(draft);
  });

  it("skips items over 128 KiB and strips blob URLs, tokens, and extra fields", () => {
    const store = makeMemoryStorage();
    const oversized = makeItem("big", { size: OFFLINE_ITEM_BYTES + 1 });
    const normal = {
      ...makeItem("ok"),
      auth_token: "secret-token",
      apiResponse: { raw: true },
    } as ShelfItem;
    const blobPreview = makeItem("blob-item");
    const tokenPreview = makeItem("token-item");
    const binaryItem = makeItem("bin-item", { name: "photo.png", mime: "image/png" });

    const previews = new Map<string, string>([
      ["ok", "safe preview"],
      ["blob-item", "blob:https://remote.univerlab.org/1234"],
      ["token-item", "Bearer secret-jwt-token"],
      ["bin-item", "PNG\u0000binary-data"],
    ]);

    saveOfflineShelf([oversized, normal, blobPreview, tokenPreview, binaryItem], previews, null, store);
    const hydrated = loadOfflineShelf(store);

    expect(hydrated.items.map((row) => row.file_id)).toEqual([
      "ok",
      "blob-item",
      "token-item",
      "bin-item",
    ]);
    expect(hydrated.previews.get("ok")).toBe("safe preview");
    expect(hydrated.previews.has("blob-item")).toBe(false);
    expect(hydrated.previews.has("token-item")).toBe(false);
    expect(hydrated.previews.has("bin-item")).toBe(false);
    const rawSaved = store.data.get(OFFLINE_KEY) ?? "";
    expect(rawSaved).not.toContain("secret-token");
    expect(rawSaved).not.toContain("apiResponse");
    expect(rawSaved).not.toContain("blob:");
    expect(rawSaved).not.toContain("binary-data");
  });

  it("evicts oldest entries FIFO to enforce the 1 MiB total cap", () => {
    const store = makeMemoryStorage();
    const chunk = "x".repeat(100_000);
    const items: ShelfItem[] = [];
    const previews = new Map<string, string>();
    // 14 items * ~100 KB > 1 MiB (1_048_576 bytes).
    for (let i = 0; i < 14; i += 1) {
      const id = `item-${String(i).padStart(2, "0")}`;
      items.push(makeItem(id, { size: 100_000, created_at: 1000 + i }));
      previews.set(id, chunk);
    }

    const ok = saveOfflineShelf(items, previews, null, store);
    expect(ok).toBe(true);

    const raw = store.data.get(OFFLINE_KEY) ?? "";
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(MAX_OFFLINE_SHELF_BYTES);

    const hydrated = loadOfflineShelf(store);
    expect(hydrated.items.length).toBeGreaterThan(0);
    expect(hydrated.items.length).toBeLessThan(14);
    // Oldest items were evicted first; newest item survived.
    expect(hydrated.items.some((row) => row.file_id === "item-00")).toBe(false);
    expect(hydrated.items[hydrated.items.length - 1]?.file_id).toBe("item-13");
  });

  it("handles QuotaExceededError gracefully without wiping prior or unrelated keys", () => {
    const prior = JSON.stringify({ v: 1, entries: [{ item: makeItem("old") }] });
    const data = new Map<string, string>([
      [OFFLINE_KEY, prior],
      ["unrelated.key", "keep-me"],
    ]);
    const throwingStore: OfflineStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: () => {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      },
      removeItem: (key) => {
        data.delete(key);
      },
    };

    const ok = saveOfflineShelf([makeItem("new")], new Map(), null, throwingStore);
    expect(ok).toBe(false);
    expect(data.get(OFFLINE_KEY)).toBe(prior);
    expect(data.get("unrelated.key")).toBe("keep-me");
  });

  it("hydrates shelf offline on reload and reconciles on reconnect without overwriting drafts", () => {
    const cachedItem = makeItem("cached-1", { session_id: null, name: "readme.md", mime: "text/markdown" });
    saveOfflineShelf([cachedItem], new Map([["cached-1", "# Cached"]]));

    // User has active edits in sessionStorage prompt draft.
    const activeDraft: PromptDraft = {
      sections: [{ title: "instruction", content: "User edited prompt" }],
      skills: ["docs"],
    };
    saveDraft(activeDraft);

    // Simulate offline reload.
    Object.defineProperty(globalThis.navigator, "onLine", { value: false, configurable: true });
    const sessions = new SessionStore();
    const sent: string[] = [];
    const offlineController = new ShelfController({
      send: (frame) => {
        sent.push(frame);
        return false;
      },
      sessions,
    });
    expect(offlineController.enabled()).toBe(true);
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    offlineController.open(parent);
    expect(parent.querySelectorAll(".shelf-item")).toHaveLength(1);
    expect(parent.querySelector(".shelf-item")?.getAttribute("data-file-id")).toBe("cached-1");
    offlineController.close();

    // Simulate reconnect with authoritative host shelf list.
    Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
    offlineController.handleHello(["shelf"]);
    const hostItem = makeItem("live-1", { session_id: null, name: "live.txt" });
    offlineController.handleList({ req: null, id: null, items: [hostItem] });

    // Draft edits remain intact; shelf reconciled to host list.
    expect(sessionStorage.getItem(DRAFT_STORAGE_KEY)).toBe(JSON.stringify(activeDraft));
    expect(loadDraft()).toEqual(activeDraft);
    expect(loadOfflineShelf().items.map((item) => item.file_id)).toEqual(["live-1"]);
    offlineController.dispose();
  });
});
