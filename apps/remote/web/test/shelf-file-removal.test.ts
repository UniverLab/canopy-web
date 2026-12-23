// SPDX-License-Identifier: Apache-2.0
// The on-phone copies leave with the file they copied: when the shelf
// removes it, when its session ends, and when the user signs out.
import { beforeEach, describe, expect, it } from "vitest";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { SHELF_FILE_DB_NAME, ShelfFileCache } from "../src/shelf-file-cache.js";
import type { CachedFileScope } from "../src/shelf-file-cache.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore } from "../src/sessions.js";

const ME: CachedFileScope = { uid: 7, host: "host-a" };
const OTHER_HOST: CachedFileScope = { uid: 7, host: "host-b" };
const OTHER_USER: CachedFileScope = { uid: 8, host: "host-a" };
const BYTES = new Uint8Array([1, 2, 3, 4]);

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: null,
    name: "photo.png",
    mime: "image/png",
    size: BYTES.byteLength,
    caption: null,
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

function session(id: string): SessionItem {
  return {
    id,
    name: id,
    cli: "muse",
    model: "spark",
    workdir: "/home/u/demo",
    status: "running",
    kind: "agent",
    lastOutputAt: 1793100000_000,
  };
}

function clearDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.deleteDatabase(SHELF_FILE_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("delete failed"));
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await clearDb();
});

describe("shelf file removal", () => {
  it("drops the stored copy when the shelf removes the file", async () => {
    const files = new ShelfFileCache();
    const item = shelfItem();
    await files.put(ME, item, BYTES);
    const shelf = new ShelfController({ send: () => true, files });
    shelf.setScope(ME);
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: [item] });

    shelf.handleRemoved(item.file_id);

    await expect(files.get(ME, item)).resolves.toBeNull();
  });

  it("drops the stored copies of an ended session with its shelf", async () => {
    const files = new ShelfFileCache();
    const sessions = new SessionStore();
    sessions.replace([session("s1")]);
    const item = shelfItem({ file_id: "f2", session_id: "s1" });
    const shelf = new ShelfController({ send: () => true, files, sessions });
    shelf.setScope(ME);
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: [item] });
    await files.put(ME, item, BYTES);

    // The connection is replaced, and the session is gone from the new list.
    shelf.handleHello(["shelf"]);
    sessions.replace([]);

    await expect(files.get(ME, item)).resolves.toBeNull();
  });

  it("clears the signed-out user's copies on every host and keeps the others", async () => {
    const files = new ShelfFileCache();
    const item = shelfItem();
    await files.put(ME, item, BYTES);
    await files.put(OTHER_HOST, item, BYTES);
    await files.put(OTHER_USER, item, BYTES);
    const shelf = new ShelfController({ send: () => true, files });
    shelf.setScope(ME);

    await shelf.purgeStoredFiles();

    await expect(files.get(ME, item)).resolves.toBeNull();
    await expect(files.get(OTHER_HOST, item)).resolves.toBeNull();
    await expect(files.get(OTHER_USER, item)).resolves.not.toBeNull();
  });

  it("leaves the cache alone for a file removed after sign-out", async () => {
    const files = new ShelfFileCache();
    const item = shelfItem();
    const shelf = new ShelfController({ send: () => true, files });
    shelf.setScope(ME);
    await shelf.purgeStoredFiles();
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: [item] });
    await files.put(OTHER_USER, item, BYTES);

    shelf.handleRemoved(item.file_id);

    await expect(files.get(OTHER_USER, item)).resolves.not.toBeNull();
  });
});
