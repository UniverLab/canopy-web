// SPDX-License-Identifier: Apache-2.0
// Owner notifications over the data channel: `notify{id,title,body,kind,at}`
// lets an agent push a short "done" or "needs your X" that surfaces on the
// phone even when the session is not open. Pure module: no DOM, no network.
// Split out of protocol.ts, which re-exports this module so the router, the
// stores and the views keep importing from there.

/** Why the owner is being nudged: an approval, a review, or a finished job. */
export type NotifyKind = "approval_needed" | "review_ready" | "finished";

/** One owner notification: short text only, never terminal output or bytes. */
export interface NotifyEvent {
  id: string;
  title: string;
  body: string;
  kind: NotifyKind;
  at: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// `notify{id,title,body,kind,at}`: the session id is non-empty, the title is
// 1..80 chars, the body 1..200, the kind one of the three above, and at is
// epoch milliseconds. Anything malformed is dropped like `resized` — the
// frame never carries bytes or file payloads, so there is nothing to decode.
export function parseNotify(frame: unknown): NotifyEvent | null {
  if (!isRecord(frame) || frame.t !== "notify") {
    return null;
  }
  if (typeof frame.id !== "string" || frame.id === "") {
    return null;
  }
  if (typeof frame.title !== "string" || frame.title.length < 1 || frame.title.length > 80) {
    return null;
  }
  if (typeof frame.body !== "string" || frame.body.length < 1 || frame.body.length > 200) {
    return null;
  }
  if (frame.kind !== "approval_needed" && frame.kind !== "review_ready" && frame.kind !== "finished") {
    return null;
  }
  if (typeof frame.at !== "number" || !Number.isFinite(frame.at)) {
    return null;
  }
  return { id: frame.id, title: frame.title, body: frame.body, kind: frame.kind, at: Math.floor(frame.at) };
}
