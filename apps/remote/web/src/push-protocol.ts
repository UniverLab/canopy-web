// SPDX-License-Identifier: Apache-2.0
// Web Push frames (additive to v1): the browser's notification
// subscription against one host. Each host signs its pushes with its own
// VAPID key, so the browser asks the host for that key (`push_key`), then
// subscribes and hands the subscription back (`push_subscribe`); leaving
// sends `push_unsubscribe`. The host answers each with `ok{req}` or an
// error. Without "push" in hello.features the browser sends nothing.

/** The seven notification kinds a push payload may carry. */
export type PushKind =
  | "graph_completed"
  | "graph_failed"
  | "graph_blocked"
  | "graph_approval"
  | "file_received"
  | "agent_message"
  | "push_enabled";

const PUSH_KINDS: ReadonlySet<string> = new Set([
  "graph_completed",
  "graph_failed",
  "graph_blocked",
  "graph_approval",
  "file_received",
  "agent_message",
  "push_enabled",
]);

/** A notification payload, exactly as the host's push carries it. */
export interface PushPayload {
  kind: PushKind;
  title: string;
  body: string;
  graph_id: string | null;
  /** A file_received push: the session the file came from. */
  session_id: string | null;
  /** A file_received push: the file to open in that session's Files. */
  file_id: string | null;
}

function isRecord(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === "object" && frame !== null;
}

function frameType(frame: unknown): string | null {
  if (!isRecord(frame) || typeof frame.t !== "string") {
    return null;
  }
  return frame.t;
}

/** `push_key{req}`: ask the host for its VAPID application server key. */
export function buildPushKey(req: string): string {
  return JSON.stringify({ t: "push_key", req });
}

/** `push_subscribe{req,endpoint,p256dh,auth}`: hand over the subscription. */
export function buildPushSubscribe(
  req: string,
  endpoint: string,
  p256dh: string,
  auth: string,
): string {
  return JSON.stringify({ t: "push_subscribe", req, endpoint, p256dh, auth });
}

/** `push_unsubscribe{req}`: drop this browser's subscription on the host. */
export function buildPushUnsubscribe(req: string): string {
  return JSON.stringify({ t: "push_unsubscribe", req });
}

// The host's key travels base64url without padding; anything else is not
// a key and the reply parses as absent, so no subscribe goes out.
export function parsePushKey(frame: unknown): { req: string; key: string } | null {
  if (frameType(frame) !== "push_key" || !isRecord(frame)) {
    return null;
  }
  if (typeof frame.req !== "string" || typeof frame.key !== "string" || frame.key === "") {
    return null;
  }
  if (!/^[A-Za-z0-9\-_]+$/.test(frame.key)) {
    return null;
  }
  return { req: frame.req, key: frame.key };
}

// A payload the page cannot read parses to null and the service worker
// shows its generic notification instead; every text stays a string and
// is rendered as text, never HTML.
export function parsePushPayload(value: unknown): PushPayload | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.v !== 1) {
    return null;
  }
  if (typeof value.kind !== "string" || !PUSH_KINDS.has(value.kind)) {
    return null;
  }
  if (typeof value.title !== "string" || typeof value.body !== "string") {
    return null;
  }
  const graph = value.graph_id;
  const session = value.session_id;
  const file = value.file_id;
  for (const id of [graph, session, file]) {
    if (id !== undefined && id !== null && typeof id !== "string") {
      return null;
    }
  }
  return {
    kind: value.kind as PushKind,
    title: value.title,
    body: value.body,
    graph_id: typeof graph === "string" && graph !== "" ? graph : null,
    session_id: typeof session === "string" && session !== "" ? session : null,
    file_id: typeof file === "string" && file !== "" ? file : null,
  };
}

/** The six kinds a user may switch on or off: every kind but push_enabled. */
export type PrefKind = Exclude<PushKind, "push_enabled">;

/** The switches' order on the page, as the Notifications section lists them. */
export const PUSH_KIND_LABELS: Readonly<Record<PrefKind, string>> = {
  graph_approval: "Needs your approval",
  graph_blocked: "Graph blocked",
  graph_failed: "Graph failed",
  graph_completed: "Graph finished",
  file_received: "File from an agent",
  agent_message: "Messages from agents",
};
export const PREF_KINDS = Object.keys(PUSH_KIND_LABELS) as PrefKind[];

/** One boolean per kind the host lists: whether that kind is pushed to this device. */
export type PushPrefs = Partial<Record<PrefKind, boolean>>;

/** `push_prefs{req}`: ask the host which kinds this device receives. */
export function buildPushPrefs(req: string): string {
  return JSON.stringify({ t: "push_prefs", req });
}

/** `push_prefs_set{req,kinds}`: change one kind; the others stay as they are. */
export function buildPushPrefsSet(req: string, kind: PrefKind, on: boolean): string {
  return JSON.stringify({ t: "push_prefs_set", req, kinds: { [kind]: on } });
}

/** A `push_prefs` answer: `kinds` is null when the answer is malformed. */
export interface PushPrefsReply {
  req: string;
  kinds: PushPrefs | null;
}

// Every kind but agent_message must answer a boolean; a partial or odd
// answer parses as null kinds and the page treats it as a failed request.
// agent_message is optional: a host whose list lacks it shows no switch for it.
const REQUIRED_PREF_KINDS = PREF_KINDS.filter((kind) => kind !== "agent_message");

function parsePrefKinds(value: unknown): PushPrefs | null {
  if (!isRecord(value) || !REQUIRED_PREF_KINDS.every((kind) => typeof value[kind] === "boolean")) {
    return null;
  }
  const kinds: PushPrefs = {};
  for (const kind of PREF_KINDS) {
    const on = value[kind];
    if (typeof on === "boolean") {
      kinds[kind] = on;
    }
  }
  return kinds;
}

/** A `push_prefs` frame: null unless it is one, with a string req. */
export function parsePushPrefs(frame: unknown): PushPrefsReply | null {
  if (frameType(frame) !== "push_prefs" || !isRecord(frame)) {
    return null;
  }
  if (typeof frame.req !== "string") {
    return null;
  }
  return { req: frame.req, kinds: parsePrefKinds(frame.kinds) };
}
