// SPDX-License-Identifier: Apache-2.0
/**
 * The session lifecycle the room enforces: the door attests the session
 * behind every device socket (`jti`/`exp` headers into the attachment),
 * `POST /internal/session-logout` closes every socket holding the revoked
 * `jti`, and the Durable Object alarm closes sockets whose session expired
 * and re-arms to the nearest expiry still open. Split out of room.ts;
 * room.ts owns the sockets and the alarm slot, this module owns the
 * session rules. Close codes stay apart on purpose: 4401 `logged_out` for
 * a revoked session, 4401 `session_expired` for a lapsed one, never by uid, so two
 * sessions of one user stay independent.
 */
import {
  RELAY_EXP_HEADER,
  RELAY_JTI_HEADER,
  SESSION_LOGOUT_PATH,
  applySecurityHeaders,
  type RoomAttachment,
} from "./protocol.js";
import type { RoomSocket, RoomState } from "./room.js";

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Record the attested session on a device attachment: the door's
 * `RELAY_JTI`/`RELAY_EXP` headers become the attachment's `jti`/`exp`,
 * which logout and expiry close by. Other roles are untouched, and
 * cookies without a jti keep their current behaviour.
 */
export function recordSessionAttachment(
  role: string | null,
  request: Request,
  attachment: RoomAttachment,
): void {
  if (role !== "device") {
    return;
  }
  const jti = request.headers.get(RELAY_JTI_HEADER);
  const expRaw = request.headers.get(RELAY_EXP_HEADER);
  const exp = expRaw === null ? NaN : Number(expRaw);
  if (jti !== null && jti !== "" && Number.isFinite(exp)) {
    attachment.jti = jti;
    attachment.exp = exp;
  }
}

/**
 * The session-logout endpoint: `POST /internal/session-logout?jti=...`
 * closes every socket holding the revoked `jti` and answers its count.
 * Returns null when this request is not a logout call, so the caller
 * falls through to the WebSocket upgrade.
 */
export function handleSessionLogout(request: Request, state: RoomState): Response | null {
  const url = new URL(request.url);
  if (url.pathname !== SESSION_LOGOUT_PATH) {
    return null;
  }
  if (request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }
  const jti = url.searchParams.get("jti");
  if (jti === null || jti === "") {
    return json({ error: "bad_request" }, 400);
  }
  return json({ closed: closeRevokedSession(state.getWebSockets(), jti) }, 200);
}

/**
 * Close every socket holding `jti`, logging the logout out. Only the
 * revoked session drops: another session of the same uid holds a
 * different jti and stays open.
 */
export function closeRevokedSession(sockets: RoomSocket[], jti: string): number {
  let closed = 0;
  for (const socket of sockets) {
    if (socket.deserializeAttachment()?.jti === jti) {
      socket.close(4401, "logged_out");
      closed += 1;
    }
  }
  return closed;
}

/**
 * Close every socket whose session expiry has passed. Sessions without an
 * expiry (cookies minted before jti) keep their current behaviour.
 */
export function closeExpiredSessions(sockets: RoomSocket[], nowMs: number): number {
  let closed = 0;
  for (const socket of sockets) {
    const exp = socket.deserializeAttachment()?.exp;
    if (exp !== undefined && exp * 1000 <= nowMs) {
      socket.close(4401, "session_expired");
      closed += 1;
    }
  }
  return closed;
}

/** The nearest session expiry among open sockets, in milliseconds, if any. */
export function nearestExp(sockets: RoomSocket[]): number | null {
  let nearest: number | null = null;
  for (const socket of sockets) {
    const exp = socket.deserializeAttachment()?.exp;
    if (exp === undefined) {
      continue;
    }
    const atMs = exp * 1000;
    if (nearest === null || atMs < nearest) {
      nearest = atMs;
    }
  }
  return nearest;
}

/**
 * Point the alarm at the nearest session expiry, without disturbing a
 * nearer hosts push it would only pre-empt: that run re-arms the expiry.
 * A socket whose session already expired arms the alarm in the past, so
 * the close lands on the next wakeup.
 */
export function scheduleSessionExpiry(state: RoomState): void {
  const run = (async () => {
    const nearest = nearestExp(state.getWebSockets());
    if (nearest === null) {
      return;
    }
    const current = await state.storage.getAlarm();
    if (current === null || nearest < current) {
      await state.storage.setAlarm(nearest);
    }
  })();
  state.waitUntil(run);
}

/**
 * The alarm's session tail: close the sessions whose expiry passed, then
 * re-arm to the nearest expiry still open — an already-passed one fires
 * again at once. The hosts frame goes out before this, in the caller.
 */
export async function closeExpiredAndRearm(state: RoomState): Promise<void> {
  closeExpiredSessions(state.getWebSockets(), Date.now());
  const nearest = nearestExp(state.getWebSockets());
  if (nearest !== null) {
    await state.storage.setAlarm(nearest);
  }
}
