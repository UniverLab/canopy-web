// SPDX-License-Identifier: Apache-2.0
// The simulated host's notification centre: the kept list, paged 50 at a
// time newest first, and the read frames. A guest is refused by the fake
// as the real host refuses it, by the identity of the connection.

const PAGE = 50;

interface FakeNotification {
  id: string;
  kind: "file_received" | "graph_completed";
  title: string;
  body: string;
  graph_id: string | null;
  session_id: string | null;
  file_id: string | null;
  created_at: number;
  read_at: number | null;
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
      id: "n1",
      kind: "file_received",
      title: "File received",
      body: "demo sent image.png",
      graph_id: null,
      session_id: "smoke",
      file_id: "f1",
      created_at: now - 60_000,
      read_at: null,
    },
  ];
}

export function createFakeNotifications(deliver: (frame: unknown) => void, guest: boolean): FakeNotifications {
  const items = seedItems(Date.now());
  const unread = (): number => items.filter((item) => item.read_at === null).length;

  function list(req: string, before: unknown): void {
    const sorted = [...items].sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? 1 : -1));
    const from = typeof before === "string" ? sorted.findIndex((item) => item.id === before) + 1 : 0;
    const page = sorted.slice(from, from + PAGE);
    deliver({ t: "notifications", req, items: page, unread: unread(), more: from + PAGE < sorted.length });
  }

  function markRead(req: string, frame: Record<string, unknown>): void {
    const at = Date.now();
    const ids = frame.all === true ? null : [frame.id];
    const changed: string[] = [];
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
        id: `n${items.length + 1}`,
        kind: "file_received",
        title: "File received",
        body: "",
        graph_id: null,
        session_id: "smoke",
        file_id: null,
        created_at: Date.now(),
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
