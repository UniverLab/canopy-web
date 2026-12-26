// SPDX-License-Identifier: Apache-2.0
/**
 * The room's frame and response builders: the JSON envelopes it sends to
 * sockets, the JSON replies to HTTP callers, the 101 upgrade and the
 * forwarded-uid parser. Pure functions, so the room and its MCP relay share
 * one wire shape.
 */
import {
  applySecurityHeaders,
  type HostItem,
  type RelayErrorCode,
  type RoomAttachment,
} from "./protocol.js";
import type { RoomSocket } from "./room.js";

/** A 101 carrying `client`, with the relay's security headers. */
export function upgradeResponse(client: RoomSocket): Response {
  const headers = applySecurityHeaders(new Headers());
  const init: ResponseInit & { webSocket: RoomSocket } = { status: 101, headers, webSocket: client };
  return new Response(null, init);
}

/** A JSON reply with the relay's security headers. */
export function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8", ...extra }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

export function errorFrame(code: RelayErrorCode): string {
  return JSON.stringify({ from: "relay", body: { t: "error", code } });
}

export function hostsFrame(items: HostItem[]): string {
  return JSON.stringify({ from: "relay", body: { t: "hosts", items } });
}

export function pongFrame(): string {
  return JSON.stringify({ from: "relay", body: { t: "pong" } });
}

/** A forwarded uid header, or null when it is missing or malformed. */
export function parseUid(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) {
    return null;
  }
  const uid = Number(value);
  return Number.isSafeInteger(uid) ? uid : null;
}

/** A guest's announcement to the hosts: who this conn belongs to. */
export function identityFrame(kind: "device_identity" | "device_left", attachment: RoomAttachment): string {
  return JSON.stringify({
    from: "relay",
    body: { t: kind, conn: attachment.conn, role: attachment.role, login: attachment.login, uid: attachment.uid },
  });
}
