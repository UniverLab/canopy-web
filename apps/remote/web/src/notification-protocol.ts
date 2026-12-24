// SPDX-License-Identifier: Apache-2.0
// The notification centre's frames (additive to v1): the host keeps every
// notification an agent raised, and the owner's browser lists them, marks
// them read, and follows live changes. Requests: `notifications_list{req,
// before?}` and `notifications_read{req, id | all: true}`. Replies and
// pushes from the host: `notifications{req,items,unread,more}`, `ok{req}`,
// `notification{item,unread}` and `notifications_state{ids,all,unread}`.
// Pure module: no DOM, no network. Malformed frames parse to null.

/** The kinds a notification may carry: the graph ones and a file sent. */
export type NotificationKind =
  | "graph_completed"
  | "graph_failed"
  | "graph_blocked"
  | "graph_approval"
  | "file_received";

const NOTIFICATION_KINDS: ReadonlySet<string> = new Set<string>([
  "graph_completed",
  "graph_failed",
  "graph_blocked",
  "graph_approval",
  "file_received",
]);

/** One kept notification, exactly as the host lists it. */
export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  graph_id: string | null;
  session_id: string | null;
  file_id: string | null;
  created_at: number;
  read_at: number | null;
}

/** A page of the list: newest first, the unread count, more to come. */
export interface NotificationPage {
  req: string;
  items: NotificationItem[];
  unread: number;
  more: boolean;
}

/** One notification raised or read, with the unread count after it. */
export interface NotificationPush {
  item: NotificationItem;
  unread: number;
}

/** A read change: the listed ids, or every one when `all` is set. */
export interface NotificationsState {
  ids: string[];
  all: boolean;
  unread: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function frameType(frame: unknown): string | null {
  if (!isRecord(frame) || typeof frame.t !== "string") {
    return null;
  }
  return frame.t;
}

function nullableText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  return value === "" ? null : value;
}

// An item is kept only when every required field reads as its type; the
// three target ids may be absent (null) but never the wrong type.
export function parseNotificationItem(value: unknown): NotificationItem | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.id !== "string" || value.id === "") {
    return null;
  }
  if (typeof value.kind !== "string" || !NOTIFICATION_KINDS.has(value.kind)) {
    return null;
  }
  if (typeof value.title !== "string" || typeof value.body !== "string") {
    return null;
  }
  const graph = nullableText(value.graph_id);
  const session = nullableText(value.session_id);
  const file = nullableText(value.file_id);
  if (graph === undefined || session === undefined || file === undefined) {
    return null;
  }
  if (typeof value.created_at !== "number" || !Number.isFinite(value.created_at)) {
    return null;
  }
  if (value.read_at !== null && value.read_at !== undefined) {
    if (typeof value.read_at !== "number" || !Number.isFinite(value.read_at)) {
      return null;
    }
  }
  return {
    id: value.id,
    kind: value.kind as NotificationKind,
    title: value.title,
    body: value.body,
    graph_id: graph,
    session_id: session,
    file_id: file,
    created_at: value.created_at,
    read_at: typeof value.read_at === "number" ? value.read_at : null,
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** `notification{item,unread}`: one raised or read notification. */
export function parseNotificationPush(frame: unknown): NotificationPush | null {
  if (frameType(frame) !== "notification" || !isRecord(frame)) {
    return null;
  }
  const item = parseNotificationItem(frame.item);
  if (item === null || !isCount(frame.unread)) {
    return null;
  }
  return { item, unread: frame.unread };
}

/** `notifications{req,items,unread,more}`: one page, unparseable items dropped. */
export function parseNotificationPage(frame: unknown): NotificationPage | null {
  if (frameType(frame) !== "notifications" || !isRecord(frame)) {
    return null;
  }
  if (typeof frame.req !== "string" || !Array.isArray(frame.items)) {
    return null;
  }
  if (!isCount(frame.unread) || typeof frame.more !== "boolean") {
    return null;
  }
  const items: NotificationItem[] = [];
  for (const raw of frame.items) {
    const item = parseNotificationItem(raw);
    if (item !== null) {
      items.push(item);
    }
  }
  return { req: frame.req, items, unread: frame.unread, more: frame.more };
}

/** `notifications_state{ids,all,unread}`: rows read on the host. */
export function parseNotificationsState(frame: unknown): NotificationsState | null {
  if (frameType(frame) !== "notifications_state" || !isRecord(frame)) {
    return null;
  }
  if (!Array.isArray(frame.ids) || !frame.ids.every((id) => typeof id === "string")) {
    return null;
  }
  if (typeof frame.all !== "boolean" || !isCount(frame.unread)) {
    return null;
  }
  return { ids: frame.ids as string[], all: frame.all, unread: frame.unread };
}

/** `notifications_list{req,before?}`: page one has no `before`. */
export function buildNotificationsList(req: string, before?: string): string {
  if (before === undefined) {
    return JSON.stringify({ t: "notifications_list", req });
  }
  return JSON.stringify({ t: "notifications_list", req, before });
}

/** `notifications_read{req,id}`: mark one notification read. */
export function buildNotificationRead(req: string, id: string): string {
  return JSON.stringify({ t: "notifications_read", req, id });
}

/** `notifications_read{req,all:true}`: mark every notification read. */
export function buildNotificationsReadAll(req: string): string {
  return JSON.stringify({ t: "notifications_read", req, all: true });
}
