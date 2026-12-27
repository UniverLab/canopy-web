// SPDX-License-Identifier: Apache-2.0
// The simulated host's notification centre: the kept list, paged 50 at a
// time newest first, and the read frames. A guest is refused by the fake
// as the real host refuses it, by the identity of the connection. Rows
// carry the host's own wire types: integer ids and RFC 3339 times.

import { NotificationCentre } from "./notification-centre.js";
import { FileOpen, openNotificationItem } from "./notification-open.js";
import { openMessageSession } from "./session-open.js";
import { newReqId } from "./protocol.js";
import type { GraphStore } from "./graph-store.js";
import type { ShelfController } from "./shelf-controller.js";

const PAGE = 50;

interface FakeNotification {
  id: number;
  kind: "file_received" | "graph_completed" | "agent_message";
  title: string;
  body: string;
  graph_id: string | null;
  session_id: string | null;
  file_id: string | null;
  created_at: string;
  read_at: string | null;
}

export interface FakeNotifications {
  /** Answers a notifications_* request; false for any other frame. */
  handle: (frame: Record<string, unknown>) => boolean;
  /** Raises a notification on the host: a `notification` frame with the unread count. */
  raise: (patch: Partial<FakeNotification>) => void;
}

function seedItems(now: number): FakeNotification[] {
  return [
    {
      id: 1,
      kind: "file_received",
      title: "File received",
      body: "demo sent image.png",
      graph_id: null,
      session_id: "smoke",
      file_id: "f1",
      created_at: new Date(now - 60_000).toISOString(),
      read_at: null,
    },
  ];
}

export function createFakeNotifications(deliver: (frame: unknown) => void, guest: boolean): FakeNotifications {
  const items = seedItems(Date.now());
  const unread = (): number => items.filter((item) => item.read_at === null).length;

  function list(req: string, before: unknown): void {
    const sorted = [...items].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
    const from = typeof before === "number" ? sorted.findIndex((item) => item.id === before) + 1 : 0;
    const page = sorted.slice(from, from + PAGE);
    deliver({ t: "notifications", req, items: page, unread: unread(), more: from + PAGE < sorted.length });
  }

  function markRead(req: string, frame: Record<string, unknown>): void {
    const at = new Date().toISOString();
    const ids = frame.all === true ? null : [frame.id];
    const changed: number[] = [];
    for (const item of items) {
      if (item.read_at === null && (ids === null || ids.includes(item.id))) {
        item.read_at = at;
        changed.push(item.id);
      }
    }
    deliver({ t: "ok", req });
    if (changed.length > 0) {
      deliver({ t: "notifications_state", ids: changed, all: frame.all === true, unread: unread() });
    }
  }

  return {
    raise(patch) {
      const item: FakeNotification = {
        id: items.length + 1,
        kind: "file_received",
        title: "File received",
        body: "",
        graph_id: null,
        session_id: "smoke",
        file_id: null,
        created_at: new Date().toISOString(),
        read_at: null,
        ...patch,
      };
      items.push(item);
      deliver({ t: "notification", item, unread: unread() });
    },
    handle(frame) {
      if (frame.t !== "notifications_list" && frame.t !== "notifications_read") {
        return false;
      }
      const req = typeof frame.req === "string" ? frame.req : "";
      if (guest) {
        deliver({ t: "error", req, code: "forbidden", message: "owner only" });
      } else if (frame.t === "notifications_list") {
        list(req, frame.before);
      } else {
        markRead(req, frame);
      }
      return true;
    },
  };
}

/** What the simulated centre opens on a tap: the same shell calls main.ts makes. */
export interface FakeCentreShell {
  showSession: (id: string, name: string) => void;
  showSessions: () => void;
  showHomeFiles: () => void;
  openGraph: (id: string, name?: string) => void;
  showFilesPane: () => void;
}

export interface FakeCentreDeps {
  send: (data: string) => boolean;
  shelf: ShelfController;
  graphs: GraphStore;
  sessionKnown: (sessionId: string) => boolean;
  shell: () => FakeCentreShell;
}

/**
 * The notification centre of the simulated host, wired as main.ts wires
 * the real one: the bell, the sheet, and a tap that opens its graph or its
 * file in the viewer.
 */
export function createFakeCentre(deps: FakeCentreDeps): NotificationCentre {
  const { shelf, graphs } = deps;
  const fileOpen = new FileOpen({
    hasFile: (fileId) => shelf.hasFile(fileId),
    sessionKnown: deps.sessionKnown,
    openPageFile: (fileId) => shelf.openPageFile(fileId),
    subscribe: (listener) => shelf.subscribe(listener),
    showFilesPane: () => deps.shell().showFilesPane(),
  });
  const showSession = (id: string | null): void => {
    const shell = deps.shell();
    if (id === null) {
      shell.showHomeFiles();
    } else {
      shell.showSession(id, id);
    }
  };
  // The same rule as main.ts: a session the host no longer lists opens the home with the note.
  const openSessionOrGone = (id: string): boolean =>
    openMessageSession(id, {
      isKnown: deps.sessionKnown,
      showSession: (sessionId) => deps.shell().showSession(sessionId, sessionId),
      showSessions: () => deps.shell().showSessions(),
    });
  return new NotificationCentre({
    send: deps.send,
    reqId: () => newReqId(),
    openItem: (item) =>
      openNotificationItem(item, {
        graphKnown: (graphId) => !graphs.hasListed() || graphs.list().some((graph) => graph.id === graphId),
        openGraph: (graphId) => deps.shell().openGraph(graphId, graphId),
        openFile: (sessionId, fileId) => fileOpen.open(sessionId, fileId, showSession),
        openSession: (sessionId) => openSessionOrGone(sessionId),
      }),
  });
}
