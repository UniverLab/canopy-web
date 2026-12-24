// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { createFakeNotifications } from "../src/fake-host-notifications.js";
import { parsePushPayload } from "../src/push-protocol.js";

function fake(guest = false) {
  const sent: Record<string, unknown>[] = [];
  const api = createFakeNotifications((frame) => sent.push(frame as Record<string, unknown>), guest);
  return { api, sent };
}

describe("simulated host notifications", () => {
  it("answers a list request with the kept items, the unread count and no more", () => {
    const { api, sent } = fake();
    expect(api.handle({ t: "notifications_list", req: "r1" })).toBe(true);
    const page = sent.at(-1);
    expect(page).toMatchObject({ t: "notifications", req: "r1", unread: 1, more: false });
    expect(Array.isArray(page?.items)).toBe(true);
  });

  it("marks one row read and answers ok then notifications_state", () => {
    const { api, sent } = fake();
    api.handle({ t: "notifications_read", req: "r2", id: "n1" });
    expect(sent.slice(-2)).toEqual([
      { t: "ok", req: "r2" },
      { t: "notifications_state", ids: ["n1"], all: false, unread: 0 },
    ]);
  });

  it("marks every row read with all", () => {
    const { api, sent } = fake();
    api.handle({ t: "notifications_read", req: "r3", all: true });
    expect(sent.at(-1)).toMatchObject({ t: "notifications_state", all: true, unread: 0 });
  });

  it("raises a notification frame with the unread count", () => {
    const { api, sent } = fake();
    api.raise({ id: "n9", file_id: "f9" });
    expect(sent.at(-1)).toMatchObject({ t: "notification", unread: 2, item: { id: "n9", file_id: "f9" } });
  });

  it("refuses a guest's notification requests with an error", () => {
    const { api, sent } = fake(true);
    expect(api.handle({ t: "notifications_list", req: "g1" })).toBe(true);
    expect(sent.at(-1)).toMatchObject({ t: "error", req: "g1", code: "forbidden" });
  });

  it("ignores frames that are not notification requests", () => {
    const { api, sent } = fake();
    expect(api.handle({ t: "shelf_list", req: "x" })).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("file_received push payloads", () => {
  it("keeps session_id and file_id, and reads absent ones as null", () => {
    const payload = parsePushPayload({
      v: 1,
      kind: "file_received",
      title: "File received",
      body: "a.png",
      session_id: "s1",
      file_id: "f1",
    });
    expect(payload).toMatchObject({ kind: "file_received", session_id: "s1", file_id: "f1", graph_id: null });
    const plain = parsePushPayload({ v: 1, kind: "graph_completed", title: "t", body: "b", graph_id: "g" });
    expect(plain).toMatchObject({ session_id: null, file_id: null, graph_id: "g" });
  });

  it("drops a payload whose file_id has the wrong type", () => {
    expect(parsePushPayload({ v: 1, kind: "file_received", title: "t", body: "b", file_id: 7 })).toBeNull();
  });
});
