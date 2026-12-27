// SPDX-License-Identifier: Apache-2.0
// The Notifications sheet's clicks: Mark all as read, the empty state, the
// load-more request, and a row whose target is gone. Runs in happy-dom.
import { afterEach, describe, expect, it } from "vitest";
import type { NotificationItem } from "../src/notification-protocol.js";
import { NotificationSheet, EMPTY_MESSAGE, GONE_MESSAGE } from "../src/notification-sheet.js";
import { NotificationStore } from "../src/notification-store.js";

function item(id: string, read: boolean): NotificationItem {
  return {
    id,
    kind: "graph_completed",
    title: `Title ${id}`,
    body: `Body ${id}`,
    graph_id: "g1",
    session_id: null,
    file_id: null,
    created_at: Date.now(),
    read_at: read ? Date.now() : null,
  };
}

function setup(openItem: () => boolean = () => true) {
  const store = new NotificationStore();
  const sent: string[] = [];
  let seq = 0;
  const sheet = new NotificationSheet(store, {
    send: (data) => {
      sent.push(data);
      return true;
    },
    reqId: () => `r${++seq}`,
    openItem: () => openItem(),
  });
  const parent = document.createElement("div");
  document.body.append(parent);
  sheet.open(parent);
  const q = <T extends Element>(sel: string) => parent.querySelector<T>(sel);
  return { store, sent, sheet, parent, q };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("notification sheet clicks", () => {
  it("asks page one without before when opened on an empty store", () => {
    const t = setup();
    expect(t.sent).toEqual([JSON.stringify({ t: "notifications_list", req: "r1" })]);
    t.sheet.close();
  });

  it("shows the empty message once a page reads with nothing in it", () => {
    const t = setup();
    expect(t.parent.textContent).not.toContain(EMPTY_MESSAGE);
    t.store.setPage({ req: "r1", items: [], unread: 0, more: false });
    expect(t.parent.textContent).toContain(EMPTY_MESSAGE);
    t.sheet.close();
  });

  it("Mark all as read sends the all frame", () => {
    const t = setup();
    t.store.setPage({ req: "r1", items: [item("1", false), item("2", false)], unread: 2, more: false });
    t.sent.length = 0;
    t.q<HTMLButtonElement>("#notif-read-all")?.click();
    expect(t.sent).toEqual([JSON.stringify({ t: "notifications_read", req: "r2", all: true })]);
    t.sheet.close();
  });

  it("Mark all as read is disabled when nothing is unread", () => {
    const t = setup();
    t.store.setPage({ req: "r1", items: [item("1", true)], unread: 0, more: false });
    expect(t.q<HTMLButtonElement>("#notif-read-all")?.disabled).toBe(true);
    t.sheet.close();
  });

  it("the load-more control asks the next page with the last id received", () => {
    const t = setup();
    t.store.setPage({ req: "r1", items: [item("1", true), item("2", true)], unread: 0, more: true });
    t.sent.length = 0;
    t.q<HTMLButtonElement>("#notif-more")?.click();
    expect(t.sent).toEqual([JSON.stringify({ t: "notifications_list", req: "r2", before: 2 })]);
    t.sheet.close();
  });

  it("a row whose target is gone says so and stays open", () => {
    const t = setup(() => false);
    t.store.setPage({ req: "r1", items: [item("1", false)], unread: 1, more: false });
    t.sent.length = 0;
    t.q<HTMLButtonElement>('[data-notif-id="1"]')?.click();
    expect(t.sent[0]).toContain('"t":"notifications_read"');
    expect(t.sheet.isOpen).toBe(true);
    expect(t.parent.textContent).toContain(GONE_MESSAGE);
    t.sheet.close();
  });

  it("an unread agent message tap marks it read and opens its session", () => {
    const opened: string[] = [];
    const t = setup(() => {
      opened.push("session");
      return true;
    });
    const message: NotificationItem = {
      ...item("7", false),
      kind: "agent_message",
      title: "Build bot",
      body: "Repo · Build bot: done",
      graph_id: null,
      session_id: "s1",
    };
    t.store.setPage({ req: "r1", items: [message], unread: 1, more: false });
    t.sent.length = 0;
    t.q<HTMLButtonElement>('[data-notif-id="7"]')?.click();
    expect(t.sent).toEqual([JSON.stringify({ t: "notifications_read", req: "r2", id: 7 })]);
    expect(opened).toEqual(["session"]);
    expect(t.sheet.isOpen).toBe(false);
    t.sheet.close();
  });

  it("a row whose target opens closes the sheet", () => {
    const t = setup(() => true);
    t.store.setPage({ req: "r1", items: [item("1", true)], unread: 0, more: false });
    t.q<HTMLButtonElement>('[data-notif-id="1"]')?.click();
    expect(t.sheet.isOpen).toBe(false);
  });
});
