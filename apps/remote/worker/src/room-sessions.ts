// SPDX-License-Identifier: Apache-2.0
/**
 * The session lifecycle the room enforces: the door attests the session
 * behind every device and guest socket (`jti`/`exp` headers into the
 * attachment), `POST /internal/guest-session` records which owner rooms a
 * guest session joined in the guest's own room,
 * `POST /internal/session-logout` closes every socket holding the revoked
 * `jti` (and returns any tracked guest owner rooms so logout reaches them),
 * and the Durable Object alarm closes sockets whose session expired and
 * re-arms to the nearest expiry still open. Split out of room.ts;
 * room.ts owns the sockets and the alarm slot, this module owns the
 * session rules. Close codes stay apart on purpose: 4401 `logged_out` for
 * a revoked session, 4401 `session_expired` for a lapsed one, never by uid, so two
 * sessions of one user stay independent.
 */
import {
  GUEST_SESSION_PATH,
  RELAY_EXP_HEADER,
  RELAY_JTI_HEADER,
  SESSION_LOGOUT_PATH,
  applySecurityHeaders,
  type RoomAttachment,
} from "./protocol.js";
import type { RoomSocket, RoomState } from "./room.js";
import { revokeMatchingTurnCredentials, type TurnLedgerHost } from "./room-turn-credentials.js";

/** Storage key holding the owner rooms a user's guest sessions joined. */
export const GUEST_SESSIONS_KEY = "guestSessions";

/** Most guest session entries one room tracks; lowest `exp` drops first. */
const MAX_GUEST_SESSIONS = 64;

/** Most owner room uids kept per guest session; oldest drops first. */
const MAX_GUEST_OWNERS = 16;

/** One guest session's tracked owner rooms and unix expiry (seconds). */
export interface GuestSessionEntry {
  owners: number[];
  exp: number;
}

/** Guest sessions by jti, stored in the guest's own room. */
export type GuestSessionsMap = Record<string, GuestSessionEntry>;

/** The slice of UserRoom that session endpoints read and mutate: guest sessions and the TURN ledger. */
export interface GuestSessionHost extends TurnLedgerHost {
  guestSessions: GuestSessionsMap;
}

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

function parsePositiveSafeInt(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Stored guest session map, or empty when the stored value is malformed. */
export function parseGuestSessions(value: unknown): GuestSessionsMap {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: GuestSessionsMap = {};
  for (const [jti, entry] of Object.entries(value as Record<string, unknown>)) {
    if (jti === "" || typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const exp = record["exp"];
    const rawOwners = record["owners"];
    if (!isPositiveSafeInt(exp) || !Array.isArray(rawOwners)) {
      continue;
    }
    const owners: number[] = [];
    for (const owner of rawOwners) {
      if (isPositiveSafeInt(owner) && !owners.includes(owner)) {
        owners.push(owner);
      }
    }
    if (owners.length === 0) {
      continue;
    }
    out[jti] = {
      owners: owners.slice(-MAX_GUEST_OWNERS),
      exp,
    };
  }
  return out;
}

/** Copy guest sessions for storage so pending writes cannot observe later mutations. */
export function serializeGuestSessions(map: GuestSessionsMap): GuestSessionsMap {
  const out: GuestSessionsMap = {};
  for (const [jti, entry] of Object.entries(map)) {
    out[jti] = { owners: [...entry.owners], exp: entry.exp };
  }
  return out;
}

/**
 * Drop expired or empty guest session entries and trim past the cap,
 * lowest `exp` first. Returns true when any entry was removed.
 */
export function pruneGuestSessions(map: GuestSessionsMap, nowSec: number): boolean {
  let changed = false;
  for (const [jti, entry] of Object.entries(map)) {
    if (entry.exp <= nowSec || entry.owners.length === 0) {
      delete map[jti];
      changed = true;
    }
  }
  const entries = Object.entries(map);
  if (entries.length > MAX_GUEST_SESSIONS) {
    entries.sort((left, right) => left[1].exp - right[1].exp);
    const drop = entries.length - MAX_GUEST_SESSIONS;
    for (let index = 0; index < drop; index += 1) {
      const key = entries[index]?.[0];
      if (key !== undefined) {
        delete map[key];
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Record that guest session `jti` joined `ownerUid` until `exp`.
 * Deduplicates owners keeping newest order, caps owners per jti, prunes
 * expired entries, and drops the lowest-`exp` entries past the jti cap.
 */
export function recordGuestRoom(
  map: GuestSessionsMap,
  jti: string,
  ownerUid: number,
  exp: number,
  nowSec: number,
): void {
  pruneGuestSessions(map, nowSec);
  if (exp <= nowSec) {
    return;
  }
  const existing = Object.hasOwn(map, jti) ? map[jti] : undefined;
  const owners = existing ? existing.owners.filter((uid) => uid !== ownerUid) : [];
  owners.push(ownerUid);
  const capped = owners.length > MAX_GUEST_OWNERS ? owners.slice(owners.length - MAX_GUEST_OWNERS) : owners;
  map[jti] = {
    owners: capped,
    exp: existing ? Math.max(existing.exp, exp) : exp,
  };
  pruneGuestSessions(map, nowSec);
}

/**
 * Record the attested session on a device or guest attachment: the door's
 * `RELAY_JTI`/`RELAY_EXP` headers become the attachment's `jti`/`exp`,
 * which logout and expiry close by. Hosts are untouched, and cookies
 * without a jti keep their current behaviour.
 */
export function recordSessionAttachment(
  role: string | null,
  request: Request,
  attachment: RoomAttachment,
): void {
  if (role !== "device" && role !== "guest") {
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
 * The internal session endpoints, served before the upgrade check:
 * - `POST /internal/guest-session?jti=...&owner_uid=...&exp=...` records
 *   an owner room joined by a guest session in that guest's own room.
 * - `POST /internal/session-logout?jti=...` closes every socket holding
 *   the revoked `jti`, pops any tracked guest rooms for that `jti`, and
 *   answers `{closed}` (plus `guestRooms` only when non-empty).
 * Returns null when this request targets neither path, so the caller
 * falls through to the WebSocket upgrade.
 */
export function handleSessionRequest(
  request: Request,
  state: RoomState,
  host: GuestSessionHost,
  save: () => void,
): Response | null {
  const url = new URL(request.url);
  if (url.pathname === GUEST_SESSION_PATH) {
    if (request.method !== "POST") {
      return json({ error: "method_not_allowed" }, 405);
    }
    const jti = url.searchParams.get("jti");
    const ownerUid = parsePositiveSafeInt(url.searchParams.get("owner_uid"));
    const exp = parsePositiveSafeInt(url.searchParams.get("exp"));
    if (jti === null || jti === "" || ownerUid === null || exp === null) {
      return json({ error: "bad_request" }, 400);
    }
    recordGuestRoom(host.guestSessions, jti, ownerUid, exp, Math.floor(Date.now() / 1000));
    save();
    return json({ ok: true }, 200);
  }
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
  const closed = closeRevokedSession(state.getWebSockets(), jti);
  // Sign-out also revokes every TURN credential this session was issued.
  revokeMatchingTurnCredentials(host, Math.floor(Date.now() / 1000), (record) => record.jti === jti);
  const entry = Object.hasOwn(host.guestSessions, jti) ? host.guestSessions[jti] : undefined;
  const guestRooms = entry !== undefined ? [...entry.owners] : [];
  let changed = false;
  if (entry !== undefined) {
    delete host.guestSessions[jti];
    changed = true;
  }
  if (pruneGuestSessions(host.guestSessions, Math.floor(Date.now() / 1000))) {
    changed = true;
  }
  if (changed) {
    save();
  }
  return guestRooms.length > 0 ? json({ closed, guestRooms }, 200) : json({ closed }, 200);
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
