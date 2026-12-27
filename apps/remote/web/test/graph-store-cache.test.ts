// SPDX-License-Identifier: Apache-2.0
// The graph store against the stored copy: a cached list and graph paint
// before any reply, stay unconfirmed until the reply, and a guest (no
// scope) reads and writes nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRAPH_CACHE_DB_NAME, GraphCache } from "../src/graph-cache.js";
import type { GraphCacheScope } from "../src/graph-cache.js";
import { GraphStore } from "../src/graph-store.js";
import { deleteHost, saveHost } from "../src/store.js";
import type { GraphState, GraphSummary } from "../src/protocol.js";

const ME: GraphCacheScope = { uid: 7, host: "host-a" };
const DOC = { name: "cached-sketch", nodes: [] };
const LIVE_DOC = { name: "live-sketch", nodes: [] };

function row(id: string, name = `graph ${id}`): GraphSummary {
  return {
    id,
    name,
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

function state(): GraphState {
  return {
    status: "running",
    blocked: false,
    blocker: null,
    current_spec_id: null,
    current_node: "second",
    nodes: { first: "pass", second: "running" },
    specs: [],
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

function setup(cache: GraphCache) {
  const sent: unknown[] = [];
  const store = new GraphStore({ send: (data) => (sent.push(JSON.parse(data)), true), cache });
  return { store, sent };
}

describe("graph store with the stored copy", () => {
  it("paints the stored list before any reply, and the live list replaces it", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g1", "stored one")]);
    const { store } = setup(cache);
    store.setScope(ME);
    await vi.waitFor(() => expect(store.hasCachedList()).toBe(true));
    expect(store.hasListed()).toBe(false);
    expect(store.list().map((item) => item.name)).toEqual(["stored one"]);
    store.handleGraphs([row("g2", "live two")]);
    expect(store.hasCachedList()).toBe(false);
    expect(store.list().map((item) => item.name)).toEqual(["live two"]);
    // The first reply is written to the stored copy.
    expect((await cache.readList(ME))?.map((item) => item.id)).toEqual(["g2"]);
  });

  it("paints the stored row and drawing unconfirmed until the graph reply", async () => {
    const cache = new GraphCache();
    await cache.touch(ME, "g1");
    await cache.putGraph(ME, "g1", row("g1", "stored graph"), DOC);
    const { store } = setup(cache);
    store.setScope(ME);
    store.watch("g1");
    await vi.waitFor(() => expect(store.currentDoc()).toEqual(DOC));
    expect(store.currentSummary()?.name).toBe("stored graph");
    expect(store.isConfirmed()).toBe(false);
    store.handleGraph({ summary: row("g1", "live graph"), doc: LIVE_DOC, state: state() });
    expect(store.isConfirmed()).toBe(true);
    expect(store.currentSummary()?.name).toBe("live graph");
    expect(store.currentDoc()).toEqual(LIVE_DOC);
    expect((await cache.readGraph(ME, "g1"))?.doc).toEqual(LIVE_DOC);
  });

  it("uses the live list's row over the stored one for a fresh watch", async () => {
    const cache = new GraphCache();
    await cache.touch(ME, "g1");
    await cache.putGraph(ME, "g1", row("g1", "stored graph"), DOC);
    const { store } = setup(cache);
    store.setScope(ME);
    store.handleGraphs([row("g1", "live row")]);
    store.watch("g1");
    expect(store.currentSummary()?.name).toBe("live row");
    await vi.waitFor(() => expect(store.currentDoc()).toEqual(DOC));
  });

  it("keeps the held drawing of the open graph, marked unconfirmed, on a re-watch", () => {
    const { store } = setup(new GraphCache());
    store.watch("g1");
    store.handleGraph({ summary: row("g1"), doc: LIVE_DOC, state: state() });
    store.watch("g1");
    expect(store.currentDoc()).toEqual(LIVE_DOC);
    expect(store.isConfirmed()).toBe(false);
  });

  it("clears a graph it holds no data for, as before", () => {
    const { store } = setup(new GraphCache());
    store.setScope(ME);
    store.watch("g9");
    expect(store.currentSummary()).toBeNull();
    expect(store.currentDoc()).toBeNull();
    expect(store.isConfirmed()).toBe(false);
  });

  it("a guest stores nothing and reads nothing", async () => {
    const cache = new GraphCache();
    const put = vi.spyOn(cache, "putList");
    const touch = vi.spyOn(cache, "touch");
    const readList = vi.spyOn(cache, "readList");
    const putGraph = vi.spyOn(cache, "putGraph");
    const { store } = setup(cache);
    store.handleGraphs([row("g1")]);
    store.watch("g1");
    store.handleGraph({ summary: row("g1"), doc: LIVE_DOC, state: state() });
    expect(put).not.toHaveBeenCalled();
    expect(touch).not.toHaveBeenCalled();
    expect(putGraph).not.toHaveBeenCalled();
    expect(readList).not.toHaveBeenCalled();
    expect(store.hasCachedList()).toBe(false);
  });

  it("forgets the stored list when the scope is dropped on sign-out", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g1", "stored one")]);
    const { store } = setup(cache);
    store.setScope(ME);
    await vi.waitFor(() => expect(store.hasCachedList()).toBe(true));
    store.setScope(null);
    store.reset();
    expect(store.hasCachedList()).toBe(false);
    expect(store.list()).toEqual([]);
  });
});

describe("graph cache: host removal", () => {
  it("deleteHost drops that host's stored graphs and keeps the other host's", async () => {
    const cache = new GraphCache();
    await cache.putList(ME, [row("g1")]);
    await cache.touch(ME, "g1");
    await cache.putGraph(ME, "g1", row("g1"), DOC);
    const other = { uid: 7, host: "host-b" };
    await cache.putList(other, [row("g2")]);
    await saveHost({ host_id: "host-a", host_spki: "spki-a", label: "A" });
    await deleteHost("host-a");
    expect(await cache.readList(ME)).toBeNull();
    expect(await cache.readGraph(ME, "g1")).toBeNull();
    expect(await cache.readList(other)).toEqual([row("g2")]);
  });
});
