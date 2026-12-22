// SPDX-License-Identifier: Apache-2.0
// Owner notifications share the device `d:` address space with guests, so
// only the relay can tell them apart: the host never filters. A notify
// addressed to a guest connection dies in route(), silently.

import type { RoomAttachment } from "./protocol.js";
import { applySecurityHeaders } from "./protocol.js";

/** True when the frame body is an owner notification (`t === "notify"`). */
export function isNotifyFrame(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { t?: unknown }).t === "notify";
}

/**
 * The Worker's internal owner-notify fan-out: `POST /internal/notify`
 * with an owner-notification body reaches every attached device of the
 * room, which surfaces it through the remote's existing notifications.
 * The relay itself (the daily TURN alert) is the only caller; browsers
 * never call it.
 */
export const INTERNAL_NOTIFY_PATH = "/internal/notify";

/** The socket surface the fan-out needs: send plus the role check. */
export interface NotifySocket {
  send(message: string): void;
  deserializeAttachment(): RoomAttachment | null;
}

/** The three notification kinds the browser renders; anything else is dropped like a malformed frame. */
const NOTIFY_KINDS: ReadonlySet<string> = new Set(["approval_needed", "review_ready", "finished"]);

/** True when `value` is a notification the browser will render: short text only, never terminal output or bytes. */
function isNotifyPayload(value: unknown): value is {
  id: string;
  title: string;
  body: string;
  kind: string;
  at: number;
} {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const payload = value as Record<string, unknown>;
  return (
    typeof payload["id"] === "string" &&
    payload["id"] !== "" &&
    typeof payload["title"] === "string" &&
    payload["title"].length >= 1 &&
    payload["title"].length <= 80 &&
    typeof payload["body"] === "string" &&
    payload["body"].length >= 1 &&
    payload["body"].length <= 200 &&
    typeof payload["kind"] === "string" &&
    NOTIFY_KINDS.has(payload["kind"]) &&
    typeof payload["at"] === "number" &&
    Number.isFinite(payload["at"])
  );
}

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/** Parse the internal notify query parameters and fan to attached device sockets. */
export function notifyFromUrl(sockets: NotifySocket[], url: URL): Response {
  const query = url.searchParams;
  const rawAt = query.get("at");
  return notifyResponse(sockets, {
    id: query.get("id"),
    title: query.get("title"),
    body: query.get("body"),
    kind: query.get("kind"),
    at: rawAt !== null && rawAt !== "" ? Number(rawAt) : Number.NaN,
  });
}

/**
 * Fan one owner notification to every attached device socket. Guests
 * never render notifications, so only devices hear it. Malformed bodies
 * are refused without fanning.
 */
export function notifyResponse(sockets: NotifySocket[], payload: unknown): Response {
  if (!isNotifyPayload(payload)) {
    return json({ error: "bad_notify" }, 400);
  }
  const frame = JSON.stringify({
    from: "relay",
    body: { t: "notify", id: payload.id, title: payload.title, body: payload.body, kind: payload.kind, at: Math.floor(payload.at) },
  });
  let delivered = 0;
  for (const socket of sockets) {
    if (socket.deserializeAttachment()?.role !== "device") {
      continue;
    }
    socket.send(frame);
    delivered += 1;
  }
  return json({ ok: true, delivered }, 200);
}
