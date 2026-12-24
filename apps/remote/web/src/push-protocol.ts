// SPDX-License-Identifier: Apache-2.0
// Web Push frames (additive to v1): the browser's notification
// subscription against one host. Each host signs its pushes with its own
// VAPID key, so the browser asks the host for that key (`push_key`), then
// subscribes and hands the subscription back (`push_subscribe`); leaving
// sends `push_unsubscribe`. The host answers each with `ok{req}` or an
// error. Without "push" in hello.features the browser sends nothing.

/** The six notification kinds a push payload may carry. */
export type PushKind =
  | "graph_completed"
  | "graph_failed"
  | "graph_blocked"
  | "graph_approval"
  | "file_received"
  | "push_enabled";

const PUSH_KINDS: ReadonlySet<string> = new Set([
  "graph_completed",
  "graph_failed",
  "graph_blocked",
  "graph_approval",
  "file_received",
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
