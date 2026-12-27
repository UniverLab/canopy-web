// SPDX-License-Identifier: Apache-2.0
// The Graphs tab's stored copy: the last list, and for each recently
// watched graph its last row and drawing document, kept in IndexedDB so
// a reopen paints at once while the host answers. Records are kept apart
// per signed-in user and host. The 20 graphs whose watch started most
// recently are kept; the oldest watch goes first. Every method degrades
// silently: a browser that refuses storage leaves the tab on the network
// path, as before.

import type { GraphSummary } from "./graphs-protocol.js";

export const GRAPH_CACHE_DB_NAME = "canopy-remote-graphs";
export const GRAPH_LISTS_STORE = "lists";
export const GRAPH_WATCHES_STORE = "watches";
/** The graphs kept per user and host; the oldest watch goes first. */
export const GRAPH_CACHE_MAX_WATCHES = 20;

/** Whose graphs these are: the signed-in user and the paired host. */
export interface GraphCacheScope {
  uid: number;
  host: string;
}

/** What a graph's stored copy holds: its last row and drawing document. */
export interface CachedGraph {
  row: GraphSummary | null;
  doc: unknown;
}

interface ListRecord {
  /** `${uid}/${host}`: one list per user and host. */
  key: string;
  uid: number;
  host: string;
  items: GraphSummary[];
}

interface WatchRecord {
  /** `${uid}/${host}/${graph_id}`: one copy per user, host and graph. */
  key: string;
  uid: number;
  host: string;
  id: string;
  /** Ordering of watch starts: larger is more recent. */
  watched_at: number;
  row: GraphSummary | null;
  doc: unknown;
}

type IdbFactoryLookup = () => IDBFactory | undefined;

function listKey(scope: GraphCacheScope): string {
  return `${scope.uid}/${scope.host}`;
}

function watchKey(scope: GraphCacheScope, id: string): string {
  return `${scope.uid}/${scope.host}/${id}`;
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

function openGraphDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(GRAPH_CACHE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GRAPH_LISTS_STORE)) {
        db.createObjectStore(GRAPH_LISTS_STORE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(GRAPH_WATCHES_STORE)) {
        db.createObjectStore(GRAPH_WATCHES_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Could not open IndexedDB"));
  });
}

/** One transaction over both stores; the database closes after it. */
async function withGraphDb<T>(
  lookup: IdbFactoryLookup,
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const factory = lookup();
  if (!factory) {
    throw new Error("IndexedDB is unavailable");
  }
  const db = await openGraphDb(factory);
  try {
    const tx = db.transaction([GRAPH_LISTS_STORE, GRAPH_WATCHES_STORE], mode);
    // Armed before the body runs, so an early finish is never missed.
    const done = transactionDone(tx);
    done.catch(() => {});
    const result = await body(tx);
    await done;
    return result;
  } finally {
    db.close();
  }
}

/** The stored graphs of the Graphs tab, per user and host. */
export class GraphCache {
  private readonly lookup: IdbFactoryLookup;
  private readonly maxWatches: number;
  /** Last watch ordering handed out; keeps watch starts strictly ordered. */
  private clock = 0;

  constructor(
    lookup: IdbFactoryLookup = () => globalThis.indexedDB,
    maxWatches: number = GRAPH_CACHE_MAX_WATCHES,
  ) {
    this.lookup = lookup;
    this.maxWatches = maxWatches;
  }

  /** The last list the host sent for this user and host, or null. */
  async readList(scope: GraphCacheScope): Promise<GraphSummary[] | null> {
    try {
      const row = await withGraphDb(this.lookup, "readonly", (tx) =>
        request(tx.objectStore(GRAPH_LISTS_STORE).get(listKey(scope))),
      );
      return (row as ListRecord | undefined)?.items ?? null;
    } catch {
      return null;
    }
  }

  /** Store the list at a `graphs` reply. */
  async putList(scope: GraphCacheScope, items: GraphSummary[]): Promise<boolean> {
    const record: ListRecord = { key: listKey(scope), uid: scope.uid, host: scope.host, items };
    try {
      await withGraphDb(this.lookup, "readwrite", (tx) =>
        request(tx.objectStore(GRAPH_LISTS_STORE).put(record)),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** The stored row and drawing of one graph, or null when none is stored. */
  async readGraph(scope: GraphCacheScope, id: string): Promise<CachedGraph | null> {
    try {
      const row = await withGraphDb(this.lookup, "readonly", (tx) =>
        request(tx.objectStore(GRAPH_WATCHES_STORE).get(watchKey(scope, id))),
      );
      const record = row as WatchRecord | undefined;
      if (record === undefined || (record.row === null && record.doc === null)) {
        return null;
      }
      return { row: record.row, doc: record.doc };
    } catch {
      return null;
    }
  }

  /**
   * A watch of the graph started: it becomes the most recent. Past the cap,
   * the oldest watches go, with their rows and drawings.
   */
  async touch(scope: GraphCacheScope, id: string): Promise<boolean> {
    const at = this.nextWatchOrder();
    try {
      await withGraphDb(this.lookup, "readwrite", async (tx) => {
        const watches = tx.objectStore(GRAPH_WATCHES_STORE);
        const existing = (await request(watches.get(watchKey(scope, id)))) as WatchRecord | undefined;
        const record: WatchRecord = {
          key: watchKey(scope, id),
          uid: scope.uid,
          host: scope.host,
          id,
          watched_at: at,
          row: existing?.row ?? null,
          doc: existing?.doc ?? null,
        };
        await request(watches.put(record));
        await this.prune(watches, scope);
      });
      return true;
    } catch {
      return false;
    }
  }

  /** The row and drawing a graph reply carried. */
  async putGraph(scope: GraphCacheScope, id: string, row: GraphSummary, doc: unknown): Promise<boolean> {
    try {
      await withGraphDb(this.lookup, "readwrite", async (tx) => {
        const watches = tx.objectStore(GRAPH_WATCHES_STORE);
        const existing = (await request(watches.get(watchKey(scope, id)))) as WatchRecord | undefined;
        const record: WatchRecord = {
          key: watchKey(scope, id),
          uid: scope.uid,
          host: scope.host,
          id,
          watched_at: existing?.watched_at ?? this.nextWatchOrder(),
          row,
          doc,
        };
        await request(watches.put(record));
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Sign-out (and Forget): every copy one user holds, on every host. */
  async clearUser(uid: number): Promise<boolean> {
    return this.removeWhere((key) => key.uid === uid);
  }

  /** `deleteHost`: every copy kept for one host, whoever the user. */
  async clearHost(host: string): Promise<boolean> {
    return this.removeWhere((key) => key.host === host);
  }

  private nextWatchOrder(): number {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return this.clock;
  }

  /** Keeps the newest `maxWatches` watches of one user and host. */
  private async prune(watches: IDBObjectStore, scope: GraphCacheScope): Promise<void> {
    const rows = (await request(watches.getAll())) as WatchRecord[];
    const mine = rows
      .filter((row) => row.uid === scope.uid && row.host === scope.host)
      .sort((a, b) => b.watched_at - a.watched_at);
    for (const row of mine.slice(this.maxWatches)) {
      await request(watches.delete(row.key));
    }
  }

  private async removeWhere(matches: (row: { uid: number; host: string }) => boolean): Promise<boolean> {
    try {
      await withGraphDb(this.lookup, "readwrite", async (tx) => {
        const lists = tx.objectStore(GRAPH_LISTS_STORE);
        const watches = tx.objectStore(GRAPH_WATCHES_STORE);
        for (const row of (await request(lists.getAll())) as ListRecord[]) {
          if (matches(row)) {
            await request(lists.delete(row.key));
          }
        }
        for (const row of (await request(watches.getAll())) as WatchRecord[]) {
          if (matches(row)) {
            await request(watches.delete(row.key));
          }
        }
      });
      return true;
    } catch {
      return false;
    }
  }
}

/** The app's stored copy of the Graphs tab; reads and writes are no-ops
 * without a signed-in user (a guest shell). */
export const graphCache = new GraphCache();
