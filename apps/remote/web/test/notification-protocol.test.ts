// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  buildNotificationRead,
  buildNotificationsList,
  buildNotificationsReadAll,
  parseNotificationPage,
  parseNotificationPush,
  parseNotificationsState,
} from "../src/notification-protocol.js";

const item = {
  id: 1,
  kind: "file_received",
  title: "Report",
  body: "from agent",
  graph_id: null,
  session_id: "s1",
  file_id: "f1",
  created_at: "2026-12-26T06:10:44.501266123+00:00",
  read_at: null,
};

describe("notification frames", () => {
  it("parses a page and drops malformed items", () => {
    const page = parseNotificationPage({
      t: "notifications",
      req: "r1",
      items: [item, { ...item, id: "1" }, { ...item, created_at: 1000 }, { ...item, kind: "bogus" }],
      unread: 1,
      more: true,
    });
    expect(page).not.toBeNull();
    expect(page?.items.map((i) => i.id)).toEqual(["1"]);
    expect(page?.items[0]?.created_at).toBe(Date.parse("2026-12-26T06:10:44.501Z"));
    expect(page?.items[0]?.read_at).toBeNull();
    expect(page?.unread).toBe(1);
    expect(page?.more).toBe(true);
  });

  it("parses a raised notification with its unread count", () => {
    const push = parseNotificationPush({ t: "notification", item, unread: 3 });
    expect(push?.item.file_id).toBe("f1");
    expect(push?.unread).toBe(3);
    expect(parseNotificationPush({ t: "notification", item, unread: -1 })).toBeNull();
  });

  it("parses a read change and rejects a non-list", () => {
    expect(parseNotificationsState({ t: "notifications_state", ids: [1], all: false, unread: 0 })).toEqual({
      ids: ["1"],
      all: false,
      unread: 0,
    });
    expect(parseNotificationsState({ t: "notifications_state", ids: ["1"], all: false, unread: 0 })).toBeNull();
    expect(parseNotificationPage({ t: "notification" })).toBeNull();
  });

  it("asks page one without before, and the next page with the last id", () => {
    expect(JSON.parse(buildNotificationsList("r1"))).toEqual({ t: "notifications_list", req: "r1" });
    expect(JSON.parse(buildNotificationsList("r2", "9"))).toEqual({
      t: "notifications_list",
      req: "r2",
      before: 9,
    });
  });

  it("marks one or all as read", () => {
    expect(JSON.parse(buildNotificationRead("r3", "1"))).toEqual({ t: "notifications_read", req: "r3", id: 1 });
    expect(JSON.parse(buildNotificationsReadAll("r4"))).toEqual({ t: "notifications_read", req: "r4", all: true });
  });
});

describe("agent_message", () => {
  it("parses an agent_message row with its session, and ignores an unknown kind", () => {
    const row = {
      id: 4,
      kind: "agent_message",
      title: "Build bot",
      body: "Repo · Build bot: done",
      graph_id: null,
      session_id: "s9",
      file_id: null,
      created_at: "2026-12-26T06:10:44Z",
      read_at: null,
    };
    expect(parseNotificationPage({ t: "notifications", req: "r1", items: [row], unread: 1, more: false })?.items).toEqual([
      expect.objectContaining({ id: "4", kind: "agent_message", session_id: "s9", title: "Build bot" }),
    ]);
    const unknown = { ...row, kind: "agent_gossip" };
    expect(parseNotificationPage({ t: "notifications", req: "r1", items: [unknown], unread: 0, more: false })?.items).toEqual([]);
  });
});
