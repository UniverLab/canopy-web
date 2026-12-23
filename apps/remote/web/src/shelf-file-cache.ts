// SPDX-License-Identifier: Apache-2.0
// The shelf's file cache: downloaded files kept on the phone in IndexedDB,
// so a reload or a reopen (also offline) shows a file without a new
// transfer. Records are kept apart per signed-in user and host, and a
// stored copy is served only when its name, mime and size are the ones
// the shelf lists now. The total size is capped; the oldest copy goes
// first. Every method degrades silently: a browser that refuses storage
// simply leaves the sheet on the network path, as before.

import type { ShelfItem } from "./protocol.js";

export const SHELF_FILE_DB_NAME = "canopy-remote-shelf";
export const SHELF_FILES_STORE = "files";
export const SHELF_OWNER_STORE = "owner";
/** The most bytes the shelf keeps on the phone before the oldest goes. */
export const SHELF_FILE_CACHE_MAX_BYTES = 256 * 1024 * 1024;

const OWNER_KEY = "owner";

/** Whose files these are: the signed-in user and the paired host. */
export interface CachedFileScope {
  uid: number;
  host: string;
}

interface CachedFileRecord {
  /** `${uid}/${host}/${file_id}`: one copy per user, host and file. */
  key: string;
  uid: number;
  host: string;
  file_id: string;
  name: string;
  mime: string;
  size: number;
  stored_at: number;
  data: Uint8Array;
}

interface OwnerRecord {
  key: string;
  uid: number;
}

type IdbFactoryLookup = () => IDBFactory | undefined;

export function shelfFileKey(scope: CachedFileScope, fileId: string): string {
  return `${scope.uid}/${scope.host}/${fileId}`;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openShelfDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(SHELF_FILE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHELF_FILES_STORE)) {
        db.createObjectStore(SHELF_FILES_STORE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(SHELF_OWNER_STORE)) {
        db.createObjectStore(SHELF_OWNER_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Could not open IndexedDB"));
  });
}

/** One read or write transaction over both stores; the database closes after. */
async function withShelfDb<T>(
  lookup: IdbFactoryLookup,
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const factory = lookup();
  if (!factory) {
    throw new Error("IndexedDB is unavailable");
  }
  const db = await openShelfDb(factory);
  try {
    const tx = db.transaction([SHELF_FILES_STORE, SHELF_OWNER_STORE], mode);
    // Armed before the body runs, so a transaction that finishes early
    // is never missed; a failure surfaces through the body's own await.
    const done = transactionDone(tx);
    done.catch(() => {});
    const result = await body(tx);
    await done;
    return result;
  } finally {
    db.close();
  }
}

/**
 * The stored copies of downloaded shelf files. The cap is global, across
 * users and hosts, because it bounds what the browser keeps on the phone.
 */
export class ShelfFileCache {
  private readonly maxBytes: number;
  private readonly lookup: IdbFactoryLookup;

  constructor(
    maxBytes: number = SHELF_FILE_CACHE_MAX_BYTES,
    lookup: IdbFactoryLookup = () => globalThis.indexedDB,
  ) {
    this.maxBytes = maxBytes;
    this.lookup = lookup;
  }

  /** The stored bytes when they are the file the shelf lists now; else null. */
  async get(scope: CachedFileScope, item: ShelfItem): Promise<Uint8Array | null> {
    try {
      const record = await withShelfDb(this.lookup, "readonly", (tx) =>
        request(tx.objectStore(SHELF_FILES_STORE).get(shelfFileKey(scope, item.file_id))),
      );
      const row = record as CachedFileRecord | undefined;
      if (
        !row ||
        row.name !== item.name ||
        row.mime !== item.mime ||
        row.size !== item.size ||
        row.data.byteLength !== item.size
      ) {
        return null;
      }
      return row.data;
    } catch {
      return null;
    }
  }

  /** Store one downloaded file, then evict the oldest copies over the cap. */
  async put(scope: CachedFileScope, item: ShelfItem, bytes: Uint8Array): Promise<boolean> {
    if (bytes.byteLength > this.maxBytes) {
      return false;
    }
    const record: CachedFileRecord = {
      key: shelfFileKey(scope, item.file_id),
      uid: scope.uid,
      host: scope.host,
      file_id: item.file_id,
      name: item.name,
      mime: item.mime,
      size: bytes.byteLength,
      stored_at: Date.now(),
      // A copy on its own buffer: the caller's view may be reused.
      data: new Uint8Array(bytes),
    };
    try {
      await withShelfDb(this.lookup, "readwrite", async (tx) => {
        const files = tx.objectStore(SHELF_FILES_STORE);
        await request(files.put(record));
        await this.evictOver(files, record.key);
      });
      return true;
    } catch {
      return false;
    }
  }

  /** One file's copy goes: the shelf removed it, or its session ended. */
  async delete(scope: CachedFileScope, fileId: string): Promise<boolean> {
    try {
      await withShelfDb(this.lookup, "readwrite", (tx) =>
        request(tx.objectStore(SHELF_FILES_STORE).delete(shelfFileKey(scope, fileId))),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Every copy one host holds for one user. */
  async clearHost(uid: number, host: string): Promise<boolean> {
    return this.removeWhere((row) => row.uid === uid && row.host === host);
  }

  /** Every copy one user holds, on every host. */
  async clearUser(uid: number): Promise<boolean> {
    return this.removeWhere((row) => row.uid === uid);
  }

  /** The user whose files this browser last showed, for an offline boot. */
  async rememberOwner(uid: number): Promise<boolean> {
    try {
      await withShelfDb(this.lookup, "readwrite", (tx) => {
        const record: OwnerRecord = { key: OWNER_KEY, uid };
        return request(tx.objectStore(SHELF_OWNER_STORE).put(record));
      });
      return true;
    } catch {
      return false;
    }
  }

  async lastOwner(): Promise<number | null> {
    try {
      const row = await withShelfDb(this.lookup, "readonly", (tx) =>
        request(tx.objectStore(SHELF_OWNER_STORE).get(OWNER_KEY)),
      );
      return (row as OwnerRecord | undefined)?.uid ?? null;
    } catch {
      return null;
    }
  }

  private async removeWhere(matches: (row: CachedFileRecord) => boolean): Promise<boolean> {
    try {
      await withShelfDb(this.lookup, "readwrite", async (tx) => {
        const files = tx.objectStore(SHELF_FILES_STORE);
        const rows = (await request(files.getAll())) as CachedFileRecord[];
        for (const row of rows) {
          if (matches(row)) {
            await request(files.delete(row.key));
          }
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Oldest first, never the copy just written, until the total fits. */
  private async evictOver(files: IDBObjectStore, keep: string): Promise<void> {
    const rows = (await request(files.getAll())) as CachedFileRecord[];
    let total = rows.reduce((sum, row) => sum + row.size, 0);
    const oldest = rows
      .filter((row) => row.key !== keep)
      .sort((a, b) => a.stored_at - b.stored_at || a.key.localeCompare(b.key));
    for (const row of oldest) {
      if (total <= this.maxBytes) {
        return;
      }
      await request(files.delete(row.key));
      total -= row.size;
    }
  }
}
