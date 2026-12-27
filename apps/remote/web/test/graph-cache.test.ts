// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphSummary } from "../src/graphs-protocol.js";
import { GRAPH_CACHE_DB_NAME, GRAPH_CACHE_MAX_WATCHES, GraphCache } from "../src/graph-cache.js";
import type { GraphCacheScope } from "../src/graph-cache.js";

const ME: GraphCacheScope = { uid: 7, host: "host-a" };
const OTHER_HOST: GraphCacheScope = { uid: 7, host: "host-b" };
const OTHER_USER: GraphCacheScope = { uid: 8, host: "host-a" };
const DOC = { name: "sketch", nodes: [] };

function row(id: string): GraphSummary {
  return {
    id,
    name: `graph ${id}`,
    status: "running",
    workdir: "/home/u/demo",
    current_spec: "Draw the lane",
    current_node: "Lock repo",
    done: 1,
    total: 3,
    blocked: false,
    updated_at: 1793100000_000,
  };
}

function clearDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.deleteDatabase(GRAPH_CACHE_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("delete failed"));
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await clearDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Watch then store one graph, the way the store does on a watch and reply. */
async function watchAndStore(cache: GraphCache, scope: GraphCacheScope, id: string): Promise<void> {
  await cache.touch(scope, id);
  await cache.putGraph(scope, id, row(id), DOC);
}

describe("graph cache: the list", () => {
  it("returns the list stored for the same user and host", async () => {
    const cache = new GraphCache();
    expect(await cache.readList(ME)).toBeNull();
    expect(await cache.putList(ME, [row("g1"), row("g2")])).toBe(true);
    expect(await cache.readList(ME)).toEqual([row("g1"), row("g2")]);
  });

  it("keeps the lists of other users and hosts apart", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g1")]);
    expect(await cache.readList(OTHER_HOST)).toBeNull();
    expect(await cache.readList(OTHER_USER)).toBeNull();
  });
});

describe("graph cache: the graphs", () => {
  it("returns a stored row and drawing for the same graph", async () => {
    const cache = new GraphCache();
    await watchAndStore(cache, ME, "g1");
    expect(await cache.readGraph(ME, "g1")).toEqual({ row: row("g1"), doc: DOC });
    expect(await cache.readGraph(OTHER_USER, "g1")).toBeNull();
  });

  it("reads nothing for a graph only touched, with no reply stored yet", async () => {
    const cache = new GraphCache();
    await cache.touch(ME, "g1");
    expect(await cache.readGraph(ME, "g1")).toBeNull();
  });

  it("keeps the 20 graphs whose watch started most recently", async () => {
    const cache = new GraphCache();
    const count = GRAPH_CACHE_MAX_WATCHES + 1;
    for (let i = 0; i < count; i++) {
      await watchAndStore(cache, ME, `g${i}`);
    }
    // The oldest watch goes first; the newest 20 stay.
    expect(await cache.readGraph(ME, "g0")).toBeNull();
    expect(await cache.readGraph(ME, "g1")).not.toBeNull();
    expect(await cache.readGraph(ME, `g${count - 1}`)).not.toBeNull();
  });

  it("counts a re-watch as a new watch start, so an old graph stays", async () => {
    const cache = new GraphCache();
    await watchAndStore(cache, ME, "g0");
    for (let i = 1; i < GRAPH_CACHE_MAX_WATCHES; i++) {
      await watchAndStore(cache, ME, `g${i}`);
    }
    // Watching g0 again makes it the most recent; g1 is now the oldest.
    await cache.touch(ME, "g0");
    await watchAndStore(cache, ME, "g20");
    expect(await cache.readGraph(ME, "g0")).not.toBeNull();
    expect(await cache.readGraph(ME, "g1")).toBeNull();
  });

  it("does not count the list record toward the 20 graphs", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g0")]);
    for (let i = 0; i < GRAPH_CACHE_MAX_WATCHES; i++) {
      await watchAndStore(cache, ME, `g${i}`);
    }
    expect(await cache.readGraph(ME, "g0")).not.toBeNull();
    expect(await cache.readList(ME)).toEqual([row("g0")]);
  });
});

describe("graph cache: drops", () => {
  it("drops every record of the user on every host, and no one else's", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g1")]);
    await watchAndStore(cache, ME, "g1");
    await watchAndStore(cache, OTHER_HOST, "g1");
    await cache.putList(OTHER_USER, [row("g9")]);
    expect(await cache.clearUser(ME.uid)).toBe(true);
    expect(await cache.readList(ME)).toBeNull();
    expect(await cache.readGraph(ME, "g1")).toBeNull();
    expect(await cache.readGraph(OTHER_HOST, "g1")).toBeNull();
    expect(await cache.readList(OTHER_USER)).toEqual([row("g9")]);
  });

  it("drops one host's records, whoever the user, and keeps the rest", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g1")]);
    await watchAndStore(cache, ME, "g1");
    await cache.putList(OTHER_HOST, [row("g2")]);
    await watchAndStore(cache, OTHER_USER, "g1");
    expect(await cache.clearHost("host-a")).toBe(true);
    expect(await cache.readList(ME)).toBeNull();
    expect(await cache.readGraph(ME, "g1")).toBeNull();
    expect(await cache.readGraph(OTHER_USER, "g1")).toBeNull();
    expect(await cache.readList(OTHER_HOST)).toEqual([row("g2")]);
  });

  it("degrades silently when storage is refused", async () => {
    const cache = new GraphCache(() => undefined);
    expect(await cache.putList(ME, [row("g1")])).toBe(false);
    expect(await cache.readList(ME)).toBeNull();
    expect(await cache.touch(ME, "g1")).toBe(false);
    expect(await cache.readGraph(ME, "g1")).toBeNull();
    expect(await cache.clearUser(ME.uid)).toBe(false);
  });
});
