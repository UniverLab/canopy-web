// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { FileOpen, openNotificationItem } from "../src/notification-open.js";
import { dayHeading, renderNotificationGroups, renderNotificationRow, GONE_MESSAGE } from "../src/notification-sheet.js";
import { icon } from "../src/icons-dom.js";
import type { NotificationItem } from "../src/notification-protocol.js";
import { renderPushRow } from "../src/push-view.js";

function setup(known: string[], pageHas: string[], sessions: string[] = ["s1"]) {
  const listeners = new Set<() => void>();
  const shown: string[] = [];
  let filesPane = 0;
  const opened: string[] = [];
  const fileOpen = new FileOpen({
    hasFile: (id) => known.includes(id),
    sessionKnown: (id) => sessions.includes(id),
    openPageFile: (id) => {
      if (!pageHas.includes(id)) {
        return false;
      }
      opened.push(id);
      return true;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    showFilesPane: () => {
      filesPane += 1;
    },
  });
  return {
    fileOpen,
    shown,
    opened,
    filesPane: () => filesPane,
    mountPage: () => [...listeners].forEach((listener) => listener()),
  };
}

function item(patch: Partial<NotificationItem>): NotificationItem {
  return {
    id: "n",
    kind: "file_received",
    title: "File received",
    body: "a.png",
    graph_id: null,
    session_id: "s1",
    file_id: "f1",
    created_at: Date.now(),
    read_at: null,
    ...patch,
  };
}

describe("file_received opening", () => {
  it("a sheet tap on an unknown file opens nothing", () => {
    const t = setup([], ["f1"]);
    const shown: Array<string | null> = [];
    expect(t.fileOpen.open("s1", "f1", (id) => shown.push(id))).toBe(false);
    expect(shown).toEqual([]);
  });

  it("a known file shows its session, then the viewer and Files pane open on the page mount", () => {
    const t = setup(["f1"], ["f1"]);
    const shown: Array<string | null> = [];
    expect(t.fileOpen.open("s1", "f1", (id) => shown.push(id))).toBe(true);
    expect(shown).toEqual(["s1"]);
    expect(t.opened).toEqual([]);
    t.mountPage();
    expect(t.opened).toEqual(["f1"]);
    expect(t.filesPane()).toBe(1);
    t.mountPage();
    expect(t.opened).toEqual(["f1"]);
  });

  it("a gone session opens nothing, even when its file is still known in another session", () => {
    const t = setup(["f1"], ["f1"], ["s2"]);
    const shown: Array<string | null> = [];
    expect(t.fileOpen.open("s1", "f1", (id) => shown.push(id))).toBe(false);
    expect(shown).toEqual([]);
    t.mountPage();
    expect(t.opened).toEqual([]);
    expect(t.filesPane()).toBe(0);
  });

  it("a null session shows the home Files, and the viewer opens there on the page mount", () => {
    const t = setup(["f1"], ["f1"]);
    const shown: Array<string | null> = [];
    expect(t.fileOpen.arm(null, "f1", (id) => shown.push(id))).toBe(true);
    expect(shown).toEqual([null]);
    t.mountPage();
    expect(t.opened).toEqual(["f1"]);
  });
});

describe("openNotificationItem", () => {
  const base = { kind: "graph_completed", graph_id: "g1", session_id: null, file_id: null } as const;
  const targets = (over: { graphKnown?: boolean; fileOpens?: boolean }) => {
    const calls: string[] = [];
    return {
      calls,
      targets: {
        graphKnown: () => over.graphKnown ?? true,
        openGraph: (id: string) => calls.push(`graph:${id}`),
        openFile: (session: string | null, file: string) => {
          calls.push(`file:${session}:${file}`);
          return over.fileOpens ?? true;
        },
        openSession: (session: string) => {
          calls.push(`session:${session}`);
          return true;
        },
      },
    };
  };

  it("opens an agent message's session, and nothing without a session", () => {
    const message = { kind: "agent_message", graph_id: null, session_id: "s1", file_id: null } as const;
    const { calls, targets: t } = targets({});
    expect(openNotificationItem(message, t)).toBe(true);
    expect(calls).toEqual(["session:s1"]);
    const none = targets({});
    expect(openNotificationItem({ ...message, session_id: null }, none.targets)).toBe(false);
    expect(none.calls).toEqual([]);
  });

  it("opens the graph when it is still on the list", () => {
    const t = targets({});
    expect(openNotificationItem(base, t.targets)).toBe(true);
    expect(t.calls).toEqual(["graph:g1"]);
  });

  it("opens nothing when the graph is gone, and says so by returning false", () => {
    const t = targets({ graphKnown: false });
    expect(openNotificationItem(base, t.targets)).toBe(false);
    expect(t.calls).toEqual([]);
  });

  it("routes a file_received to its file in its session, or the home when session is null", () => {
    const t = targets({});
    const file = { ...base, kind: "file_received" as const, graph_id: null, file_id: "f1", session_id: "s1" };
    expect(openNotificationItem(file, t.targets)).toBe(true);
    expect(openNotificationItem({ ...file, session_id: null }, t.targets)).toBe(true);
    expect(t.calls).toEqual(["file:s1:f1", "file:null:f1"]);
  });

  it("a file_received whose file is gone opens nothing", () => {
    const t = targets({ fileOpens: false });
    const file = { ...base, kind: "file_received" as const, graph_id: null, file_id: "f1", session_id: "s1" };
    expect(openNotificationItem(file, t.targets)).toBe(false);
  });
});

describe("notification sheet rendering", () => {
  const now = new Date(2026, 11, 24, 12, 0, 0).getTime();

  it("groups under Today, Yesterday and the date", () => {
    expect(dayHeading(now, now)).toBe("Today");
    expect(dayHeading(now - 86_400_000, now)).toBe("Yesterday");
    expect(dayHeading(now - 3 * 86_400_000, now)).not.toBe("Today");
    const html = renderNotificationGroups(
      [item({ id: "a", created_at: now }), item({ id: "b", created_at: now - 86_400_000 })],
      new Set(),
      now,
    );
    expect(html).toContain(">Today<");
    expect(html).toContain(">Yesterday<");
  });

  it("marks unread rows by more than colour and says so for a screen reader", () => {
    const unread = renderNotificationGroups([item({ id: "a", created_at: now })], new Set(), now);
    expect(unread).toContain("is-unread");
    expect(unread).toContain('class="sr-only">unread<');
    const read = renderNotificationGroups([item({ id: "a", created_at: now, read_at: now })], new Set(), now);
    expect(read).not.toContain("is-unread");
  });

  it("says No longer available on a row whose target is gone", () => {
    const html = renderNotificationGroups([item({ id: "a", created_at: now })], new Set(["a"]), now);
    expect(html).toContain(GONE_MESSAGE);
    const live = renderNotificationGroups([item({ id: "a", created_at: now })], new Set(), now);
    expect(live).not.toContain(GONE_MESSAGE);
  });
});

describe("settings copy", () => {
  it("says the notifications cover graphs, files and messages from agents", () => {
    const html = renderPushRow({
      supported: true,
      status: "off",
      note: null,
      iosNeedsInstall: false,
      hostLabel: "Host",
    });
    expect(html).toContain("Covers graphs, files sent by agents and messages from agents.");
  });
});

describe("agent_message rows", () => {
  it("paints the bot icon, the title and the body of the row", () => {
    const html = renderNotificationRow(
      {
        id: "9",
        kind: "agent_message",
        title: "Build bot",
        body: "Repo · Build bot: done",
        graph_id: null,
        session_id: "s1",
        file_id: null,
        created_at: 1793100000_000,
        read_at: null,
      } satisfies NotificationItem,
      false,
    );
    expect(html).toContain(icon("bot"));
    expect(html).toContain("Build bot");
    expect(html).toContain("Repo · Build bot: done");
  });
});
