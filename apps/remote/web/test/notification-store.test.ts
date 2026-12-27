// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { NotificationItem } from "../src/notification-protocol.js";
import { NotificationStore } from "../src/notification-store.js";

function item(id: string, readAt: number | null = null): NotificationItem {
  return {
    id,
    kind: "graph_completed",
    title: id,
    body: "done",
    graph_id: "g",
    session_id: null,
    file_id: null,
    created_at: 1,
    read_at: readAt,
  };
}

describe("NotificationStore", () => {
  it("appends pages in host order without duplicate ids", () => {
    const store = new NotificationStore();
    store.setPage({ req: "a", items: [item("3"), item("2")], unread: 2, more: true });
    store.setPage({ req: "b", items: [item("2"), item("1")], unread: 2, more: false });
    expect(store.list().map((i) => i.id)).toEqual(["3", "2", "1"]);
    expect(store.more()).toBe(false);
    expect(store.hasListed()).toBe(true);
  });

  it("puts a live notification on top and replaces a known one in place", () => {
    const store = new NotificationStore();
    store.setPage({ req: "a", items: [item("2"), item("1")], unread: 2, more: false });
    store.upsert({ item: item("3"), unread: 3 });
    expect(store.list().map((i) => i.id)).toEqual(["3", "2", "1"]);
    store.upsert({ item: item("1", 5), unread: 2 });
    expect(store.list().map((i) => i.id)).toEqual(["3", "2", "1"]);
    expect(store.list()[2]?.read_at).toBe(5);
    expect(store.unread()).toBe(2);
  });

  it("applies a read change to listed ids or to all", () => {
    const store = new NotificationStore();
    store.setPage({ req: "a", items: [item("2"), item("1")], unread: 2, more: false });
    store.applyState({ ids: ["2"], all: false, unread: 1 });
    expect(store.list()[0]?.read_at).not.toBeNull();
    expect(store.list()[1]?.read_at).toBeNull();
    store.applyState({ ids: [], all: true, unread: 0 });
    expect(store.list().every((i) => i.read_at !== null)).toBe(true);
    expect(store.unread()).toBe(0);
  });

  it("resets on reconnection and tells subscribers", () => {
    const store = new NotificationStore();
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.setPage({ req: "a", items: [item("1")], unread: 1, more: true });
    store.reset();
    expect(store.list()).toHaveLength(0);
    expect(store.unread()).toBe(0);
    expect(store.more()).toBe(false);
    expect(store.hasListed()).toBe(false);
    expect(calls).toBe(2);
    off();
    store.reset();
    expect(calls).toBe(2);
  });
});
