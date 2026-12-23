// SPDX-License-Identifier: Apache-2.0
// A downloaded file survives a reload: the fetcher reads the on-phone copy
// before it asks the host, and shows it with no transfer at all.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FilePart, ShelfItem } from "../src/protocol.js";
import { SHELF_FILE_DB_NAME, ShelfFileCache } from "../src/shelf-file-cache.js";
import type { CachedFileScope } from "../src/shelf-file-cache.js";
import { BlobLru, ShelfFetcher } from "../src/shelf-store.js";

const ME: CachedFileScope = { uid: 7, host: "host-a" };
const PHOTO: ShelfItem = {
  file_id: "photo-1",
  session_id: null,
  name: "sunset.png",
  mime: "image/png",
  size: 6,
  caption: null,
  from: "muse",
  created_at: 1793100000_000,
};

function clearDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.deleteDatabase(SHELF_FILE_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("delete failed"));
    req.onblocked = () => resolve();
  });
}

/** One fetcher as a page load builds it: its own blob cache, the same store. */
function pageLoad(files: ShelfFileCache, send: (data: string) => boolean) {
  const sent: string[] = [];
  const shown: { fileId: string; bytes: Uint8Array }[] = [];
  const fetcher = new ShelfFetcher({
    send: (data) => {
      sent.push(data);
      return send(data);
    },
    lru: new BlobLru(),
    onBlob: (fileId, _url, bytes) => shown.push({ fileId, bytes }),
    files,
    scope: () => ME,
  });
  return { fetcher, sent, shown };
}

/** The host answers the one shelf_get this page sent, in a single part. */
function answer(fetcher: ShelfFetcher, sent: string[], data: Uint8Array): void {
  const req = (JSON.parse(sent[0] ?? "{}") as { req: string }).req;
  const part: FilePart = { req, file_id: PHOTO.file_id, part: 1, data, last: true };
  fetcher.handlePart(part);
}

beforeEach(async () => {
  await clearDb();
});

describe("shelf file restore", () => {
  it("opens a downloaded file after a reload without asking the host again", async () => {
    const files = new ShelfFileCache();
    const first = pageLoad(files, () => true);
    first.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(first.sent).toHaveLength(1));
    answer(first.fetcher, first.sent, new Uint8Array([1, 2, 3, 4, 5, 6]));
    await vi.waitFor(() => expect(files.get(ME, PHOTO)).resolves.not.toBeNull());

    const reloaded = pageLoad(files, () => true);
    reloaded.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(reloaded.shown.map((row) => row.fileId)).toEqual([PHOTO.file_id]));
    expect(reloaded.sent).toEqual([]);
    expect(Array.from(reloaded.shown[0]?.bytes ?? [])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("still opens a stored file while offline, where the send fails", async () => {
    const files = new ShelfFileCache();
    const online = pageLoad(files, () => true);
    online.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(online.sent).toHaveLength(1));
    answer(online.fetcher, online.sent, new Uint8Array([9, 8, 7, 6, 5, 4]));
    await vi.waitFor(() => expect(files.get(ME, PHOTO)).resolves.not.toBeNull());

    const offline = pageLoad(files, () => false);
    offline.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(offline.shown).toHaveLength(1));
    expect(offline.sent).toEqual([]);
  });

  it("asks the host when the listed file changed since it was stored", async () => {
    const files = new ShelfFileCache();
    const first = pageLoad(files, () => true);
    first.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(first.sent).toHaveLength(1));
    answer(first.fetcher, first.sent, new Uint8Array([1, 2, 3, 4, 5, 6]));
    await vi.waitFor(() => expect(files.get(ME, PHOTO)).resolves.not.toBeNull());

    const reloaded = pageLoad(files, () => true);
    reloaded.fetcher.ensure({ ...PHOTO, size: 7 });
    await vi.waitFor(() => expect(reloaded.sent).toHaveLength(1));
    expect(reloaded.shown).toEqual([]);
  });

  it("fetches as before when storage is refused", async () => {
    const files = new ShelfFileCache(1024, () => undefined);
    const page = pageLoad(files, () => true);
    page.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(page.sent).toHaveLength(1));
    answer(page.fetcher, page.sent, new Uint8Array([1, 2, 3, 4, 5, 6]));
    expect(page.shown).toHaveLength(1);
  });

  it("stores each downloaded file once for the next load", async () => {
    const files = new ShelfFileCache();
    const put = vi.spyOn(files, "put");
    const page = pageLoad(files, () => true);
    page.fetcher.ensure(PHOTO);
    await vi.waitFor(() => expect(page.sent).toHaveLength(1));
    answer(page.fetcher, page.sent, new Uint8Array([1, 2, 3, 4, 5, 6]));
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
  });
});
