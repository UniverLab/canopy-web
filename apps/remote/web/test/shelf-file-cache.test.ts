// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShelfItem } from "../src/protocol.js";
import { SHELF_FILE_DB_NAME, ShelfFileCache } from "../src/shelf-file-cache.js";
import type { CachedFileScope } from "../src/shelf-file-cache.js";

const ME: CachedFileScope = { uid: 7, host: "host-a" };
const SHELF_FILE_CACHE_TEST_MAX = 1024;

function item(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: null,
    name: "clip.mp4",
    mime: "video/mp4",
    size: 40,
    caption: null,
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

function bytes(length: number, fill: number): Uint8Array {
  return new Uint8Array(length).fill(fill);
}

function clearDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.deleteDatabase(SHELF_FILE_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("delete failed"));
    req.onblocked = () => resolve();
  });
}

let clock = 0;

beforeEach(async () => {
  await clearDb();
  clock = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 1));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("shelf file cache", () => {
  it("returns the stored bytes for the same listed file", async () => {
    const cache = new ShelfFileCache();
    const data = bytes(40, 9);
    expect(await cache.put(ME, item(), data)).toBe(true);
    const got = await cache.get(ME, item());
    expect(got).not.toBeNull();
    expect(Array.from(got ?? [])).toEqual(Array.from(data));
  });

  it("serves nothing when the listed name, mime or size no longer match", async () => {
    const cache = new ShelfFileCache();
    await cache.put(ME, item(), bytes(40, 1));
    expect(await cache.get(ME, item({ name: "other.mp4" }))).toBeNull();
    expect(await cache.get(ME, item({ mime: "video/webm" }))).toBeNull();
    expect(await cache.get(ME, item({ size: 41 }))).toBeNull();
    expect(await cache.get(ME, item())).not.toBeNull();
  });

  it("keeps each user and host apart", async () => {
    const cache = new ShelfFileCache();
    await cache.put(ME, item(), bytes(40, 1));
    expect(await cache.get({ uid: 8, host: "host-a" }, item())).toBeNull();
    expect(await cache.get({ uid: 7, host: "host-b" }, item())).toBeNull();
  });

  it("refuses a file larger than the whole cap and keeps the others", async () => {
    const cache = new ShelfFileCache(100);
    expect(await cache.put(ME, item({ file_id: "big", size: 101 }), bytes(101, 2))).toBe(false);
    expect(await cache.get(ME, item({ file_id: "big", size: 101 }))).toBeNull();
  });

  it("evicts the oldest copies first once the total passes the cap", async () => {
    const cache = new ShelfFileCache(100);
    await cache.put(ME, item({ file_id: "f1" }), bytes(40, 1));
    await cache.put(ME, item({ file_id: "f2" }), bytes(40, 2));
    await cache.put(ME, item({ file_id: "f3" }), bytes(40, 3));
    expect(await cache.get(ME, item({ file_id: "f1" }))).toBeNull();
    expect(await cache.get(ME, item({ file_id: "f2" }))).not.toBeNull();
    expect(await cache.get(ME, item({ file_id: "f3" }))).not.toBeNull();
  });

  it("removes one file's copy", async () => {
    const cache = new ShelfFileCache();
    await cache.put(ME, item(), bytes(40, 1));
    expect(await cache.delete(ME, "f1")).toBe(true);
    expect(await cache.get(ME, item())).toBeNull();
  });

  it("clears one host, or every host of one user, and leaves the rest", async () => {
    const cache = new ShelfFileCache();
    const other: CachedFileScope = { uid: 7, host: "host-b" };
    const stranger: CachedFileScope = { uid: 8, host: "host-a" };
    await cache.put(ME, item({ file_id: "a" }), bytes(10, 1));
    await cache.put(other, item({ file_id: "b", size: 10 }), bytes(10, 2));
    await cache.put(stranger, item({ file_id: "c", size: 10 }), bytes(10, 3));

    expect(await cache.clearHost(7, "host-a")).toBe(true);
    expect(await cache.get(ME, item({ file_id: "a", size: 10 }))).toBeNull();
    expect(await cache.get(other, item({ file_id: "b", size: 10 }))).not.toBeNull();

    expect(await cache.clearUser(7)).toBe(true);
    expect(await cache.get(other, item({ file_id: "b", size: 10 }))).toBeNull();
    expect(await cache.get(stranger, item({ file_id: "c", size: 10 }))).not.toBeNull();
  });

  it("remembers the last user so an offline boot can find their copies", async () => {
    const cache = new ShelfFileCache();
    expect(await cache.lastOwner()).toBeNull();
    await cache.rememberOwner(7);
    await cache.rememberOwner(9);
    expect(await cache.lastOwner()).toBe(9);
  });

  it("does nothing and reports nothing when storage is refused", async () => {
    const cache = new ShelfFileCache(SHELF_FILE_CACHE_TEST_MAX, () => undefined);
    await expect(cache.get(ME, item())).resolves.toBeNull();
    await expect(cache.put(ME, item(), bytes(40, 1))).resolves.toBe(false);
    await expect(cache.delete(ME, "f1")).resolves.toBe(false);
    await expect(cache.clearUser(7)).resolves.toBe(false);
    await expect(cache.lastOwner()).resolves.toBeNull();
  });

  it("reads nothing when the browser throws on open", async () => {
    const cache = new ShelfFileCache(SHELF_FILE_CACHE_TEST_MAX, () => {
      throw new Error("storage refused");
    });
    await expect(cache.get(ME, item())).resolves.toBeNull();
    await expect(cache.put(ME, item(), bytes(40, 1))).resolves.toBe(false);
  });
});
