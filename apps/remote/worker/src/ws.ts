// SPDX-License-Identifier: Apache-2.0
/**
 * The two WebSocket doors: browsers prove the session cookie, hosts prove
 * a GitHub token plus their id and label. Browsers land in their own
 * UserRoom, or — with `?guest_of=<uid>&invite=<code>` — in that owner's
 * room as guests, carrying their own GitHub identity. The room admits only
 * guests whose invite hash matches a live host-published invite for their
 * uid, one socket per login, and only trusts the X-Relay-* headers set
 * here; what an invited guest may do is the hub's call.
 */
import { sha256Hex } from "./codec.js";
import {
  RevocationUnavailableError,
  sessionCookieValue,
  verifySessionDetailed,
  type RevokedKV,
} from "./auth.js";
import { UpstreamError, verifyHostStatus } from "./github.js";
import {
  rateLimited,
  recordFailure,
  type HostRateLimitNamespace,
} from "./host-rate-limit.js";
import { isOriginAllowed, parseAllowedOrigins } from "./origin.js";
import {
  GUEST_SESSION_PATH,
  HOST_DIRECTORY_ROOM_NAME,
  HOST_LOOKUP_PATH,
  HOST_REJECTED_PATH,
  HOST_SEEN_PATH,
  RELAY_HOST_ID_HEADER,
  RELAY_EXP_HEADER,
  RELAY_INVITE_HASH_HEADER,
  RELAY_JTI_HEADER,
  RELAY_LABEL_HEADER,
  RELAY_LOGIN_HEADER,
  RELAY_ROLE_HEADER,
  RELAY_UID_HEADER,
  applySecurityHeaders,
} from "./protocol.js";

/** A room stub, narrowed to the one call the Worker makes. */
export interface RoomStub {
  fetch(request: Request): Promise<Response>;
}

/** The UserRoom binding, narrowed to naming a room by user id. */
export interface RoomNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): RoomStub;
}

/** What the WebSocket doors need from the environment. */
export interface WsEnv {
  USER_ROOM: RoomNamespace;
  SESSION_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  SESSION_REVOKED?: RevokedKV;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  HOST_RATE_LIMIT?: HostRateLimitNamespace;
}

const BEARER_PATTERN = /^Bearer (.+)$/;
const HOST_ID_PATTERN = /^[0-9a-f]{16}$/;

function json(body: unknown, status: number, retryAfter?: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  if (retryAfter !== undefined) {
    headers.set("retry-after", String(retryAfter));
  }
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Forward the upgrade to `room` with the relay headers set and the
 * caller's credentials stripped.
 */
function forward(
  req: Request,
  room: RoomStub,
  role: string,
  hostId?: string,
  label?: string,
  login?: string,
  uid?: number,
  inviteHash?: string,
  jti?: string,
  exp?: number,
): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete("cookie");
  headers.delete("authorization");
  // A client can send anything: drop every forged relay header before the
  // door sets the trusted ones, so the room only ever sees door values.
  // Snapshot the names first: deleting while iterating live headers skips entries.
  for (const name of [...headers.keys()]) {
    if (name.startsWith("x-relay-")) {
      headers.delete(name);
    }
  }
  headers.set(RELAY_ROLE_HEADER, role);
  if (hostId !== undefined) {
    headers.set(RELAY_HOST_ID_HEADER, hostId);
  }
  if (label !== undefined) {
    headers.set(RELAY_LABEL_HEADER, label);
  }
  if (login !== undefined && uid !== undefined) {
    headers.set(RELAY_LOGIN_HEADER, login);
    headers.set(RELAY_UID_HEADER, String(uid));
  }
  if (inviteHash !== undefined) {
    headers.set(RELAY_INVITE_HASH_HEADER, inviteHash);
  }
  if (jti !== undefined && exp !== undefined) {
    headers.set(RELAY_JTI_HEADER, jti);
    headers.set(RELAY_EXP_HEADER, String(exp));
  }
  return room.fetch(new Request("https://user-room/", { headers }));
}

function roomFor(env: WsEnv, uid: number): RoomStub {
  return env.USER_ROOM.get(env.USER_ROOM.idFromName(String(uid)));
}

/**
 * A browser socket: the session cookie names its room — or, with a
 * `guest_of` query, the owner's room, as a guest carrying the caller's
 * own GitHub identity. The room admits the guest only when the invite hash
 * matches a live host-published invite for its uid; the hub authorizes
 * what it may do, from the identity headers forwarded here.
 *
 * Door errors: `misconfigured` (500, no secret), `forbidden_origin` (403,
 * foreign Origin), `unauthorized` (401, no or bad session),
 * `revocation_unavailable` (503, the revocation set cannot be read),
 * `bad_guest` (400, malformed guest_of), `bad_invite` (403, missing invite
 * here or no live matching invite in the room).
 */
export async function handleDeviceWs(req: Request, env: WsEnv): Promise<Response> {
  const sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret) {
    return json({ error: "misconfigured" }, 500);
  }
  if (!isOriginAllowed(req.headers.get("origin"), parseAllowedOrigins(env.ALLOWED_ORIGINS))) {
    return json({ error: "forbidden_origin" }, 403);
  }
  const value = sessionCookieValue(req);
  if (!value) {
    return json({ error: "unauthorized" }, 401);
  }
  let session;
  try {
    session = await verifySessionDetailed(
      value,
      sessionSecret,
      Math.floor(Date.now() / 1000),
      env.SESSION_REVOKED,
    );
  } catch (error) {
    if (error instanceof RevocationUnavailableError) {
      return json({ error: "revocation_unavailable" }, 503);
    }
    throw error;
  }
  if (session === null) {
    return json({ error: "unauthorized" }, 401);
  }
  const params = new URL(req.url).searchParams;
  const guestOf = params.get("guest_of");
  if (guestOf === null || guestOf === String(session.uid)) {
    return forward(
      req,
      roomFor(env, session.uid),
      "device",
      undefined,
      undefined,
      session.login,
      session.uid,
      undefined,
      session.jti,
      session.exp,
    );
  }
  if (!/^[1-9][0-9]*$/.test(guestOf)) {
    return json({ error: "bad_guest" }, 400);
  }
  // Digits past 2^53 lose precision in a Number and would land the guest
  // in another owner's room: fail closed like the room's own uid check.
  const ownerUid = Number(guestOf);
  if (!Number.isSafeInteger(ownerUid)) {
    return json({ error: "bad_guest" }, 400);
  }
  const invite = params.get("invite");
  if (invite === null || invite === "") {
    return json({ error: "bad_invite" }, 403);
  }
  // The room compares hashes; the cleartext code never leaves this door.
  const inviteHash = await sha256Hex(invite);
  const response = await forward(
    req,
    roomFor(env, ownerUid),
    "guest",
    undefined,
    undefined,
    session.login,
    session.uid,
    inviteHash,
    session.jti,
    session.exp,
  );
  if (response.status === 101 && session.jti !== undefined && session.exp !== undefined) {
    await recordGuestSession(env, session.uid, session.jti, ownerUid, session.exp);
  }
  return response;
}

/**
 * Record the joined owner room in the guest's own room so logout reaches
 * it. Best effort: a failure never refuses an accepted guest socket.
 */
async function recordGuestSession(
  env: WsEnv,
  guestUid: number,
  jti: string,
  ownerUid: number,
  exp: number,
): Promise<void> {
  try {
    const params = new URLSearchParams({
      jti,
      owner_uid: String(ownerUid),
      exp: String(exp),
    });
    await roomFor(env, guestUid).fetch(
      new Request(`https://user-room${GUEST_SESSION_PATH}?${params}`, { method: "POST" }),
    );
  } catch {
    // The guest room is only for logout fan-out; the socket stays open.
  }
}

/**
 * A host socket: GitHub token plus id and label, verified then forwarded.
 *
 * A rejected token counts one failure against the client address. It
 * records the host in its owner's room — so the device page shows the
 * host as `needs_login`, always with the label the host registered —
 * only when the relay can tie the rejection to the host's credentials:
 * either GitHub attested a user matching the directory owner (a 200
 * `/user` before a foreign-app or wrong-user app check), or (on a bare
 * 401, which is what GitHub returns for a revoked token as well as a
 * junk one) the presented token's SHA-256 matches the hash stored when
 * that host last verified. A junk token plus a known host id records
 * nothing. Ten rejections in ten minutes from one address answer 429
 * without asking GitHub. A GitHub outage answers 503 and touches no
 * room. A verified host writes the directory (including its token hash),
 * then the room clears any rejection when it accepts the socket; a pass
 * never clears the address's failure count.
 */
export async function handleHostWs(
  req: Request,
  env: WsEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const authorization = req.headers.get("authorization");
  const bearer = authorization === null ? null : BEARER_PATTERN.exec(authorization);
  if (bearer === null) {
    return json({ error: "unauthorized" }, 401);
  }
  const hostId = req.headers.get("x-canopy-host-id");
  if (hostId === null || !HOST_ID_PATTERN.test(hostId)) {
    return json({ error: "bad_host_id" }, 400);
  }
  const label = req.headers.get("x-canopy-host-label");
  if (label === null || label.length < 1 || label.length > 64) {
    return json({ error: "bad_label" }, 400);
  }
  // Malformed credentials never reach the limiter or GitHub; without an
  // address there is nothing to count against, so the limiter is skipped.
  const ip = req.headers.get("CF-Connecting-IP");
  if (ip !== null && env.HOST_RATE_LIMIT !== undefined) {
    const brake = await rateLimited(env.HOST_RATE_LIMIT, ip);
    if (brake.limited) {
      return json({ error: "rate_limited" }, 429, brake.retryAfter);
    }
  }
  const token = bearer[1] as string;
  let status;
  try {
    status = await verifyHostStatus(token, env, fetchImpl);
  } catch (error) {
    if (error instanceof UpstreamError) {
      return json({ error: "upstream" }, 503, 30);
    }
    throw error;
  }
  const tokenHash = await sha256Hex(token);
  if (status.kind === "unauth") {
    if (ip !== null && env.HOST_RATE_LIMIT !== undefined) {
      await recordFailure(env.HOST_RATE_LIMIT, ip);
    }
    if (status.user !== undefined) {
      await recordRejection(env, hostId, status.user.id, undefined);
    } else {
      await recordRejection(env, hostId, undefined, tokenHash);
    }
    return json({ error: "unauthorized" }, 401);
  }
  await recordSeen(env, hostId, status.user.id, label, tokenHash);
  return forward(req, roomFor(env, status.user.id), "host", hostId, label);
}

/** The directory room, keyed by its fixed name. */
function directoryRoom(env: WsEnv): RoomStub {
  return env.USER_ROOM.get(env.USER_ROOM.idFromName(HOST_DIRECTORY_ROOM_NAME));
}

/**
 * Record a verified host in the directory, along with the SHA-256 hash
 * of its verified token. Failures never block the connection: the room
 * still forwards below.
 */
async function recordSeen(
  env: WsEnv,
  hostId: string,
  uid: number,
  label: string,
  tokenHash: string,
): Promise<void> {
  try {
    const params = new URLSearchParams({
      host_id: hostId,
      uid: String(uid),
      label,
      token_hash: tokenHash,
    });
    await directoryRoom(env).fetch(new Request(`https://user-room${HOST_SEEN_PATH}?${params}`, { method: "POST" }));
  } catch {
    // The directory is a hint; the live connection is what matters.
  }
}

/**
 * Record a 401 rejection in the owner's room so the device page shows
 * `needs_login`. When GitHub attested a uid, it must match the
 * directory's owner; on a bare 401, `tokenHash` must match the hash
 * saved when that host last verified. The stored label is always the
 * registered one, never the caller's. Unknown host ids, missing hashes,
 * or mismatches record nothing; failures still answer 401.
 */
async function recordRejection(
  env: WsEnv,
  hostId: string,
  attestedUid: number | undefined,
  tokenHash: string | undefined,
): Promise<void> {
  try {
    const lookup = new URLSearchParams({ host_id: hostId });
    if (tokenHash !== undefined) {
      lookup.set("token_hash", tokenHash);
    }
    const found = await directoryRoom(env).fetch(
      new Request(`https://user-room${HOST_LOOKUP_PATH}?${lookup}`),
    );
    if (!found.ok) {
      return;
    }
    let entry: Record<string, unknown>;
    try {
      entry = (await found.json()) as Record<string, unknown>;
    } catch {
      return;
    }
    const uid = entry["uid"];
    const registeredLabel = entry["label"];
    if (typeof uid !== "number" || !Number.isSafeInteger(uid) || uid <= 0) {
      return;
    }
    const matched =
      attestedUid !== undefined ? uid === attestedUid : entry["token_matched"] === true;
    if (!matched) {
      return;
    }
    if (typeof registeredLabel !== "string" || registeredLabel.length < 1 || registeredLabel.length > 64) {
      return;
    }
    const params = new URLSearchParams({
      host_id: hostId,
      label: registeredLabel,
      rejected_at: String(Math.floor(Date.now() / 1000)),
    });
    await env.USER_ROOM.get(env.USER_ROOM.idFromName(String(uid))).fetch(
      new Request(`https://user-room${HOST_REJECTED_PATH}?${params}`, { method: "POST" }),
    );
  } catch {
    // A missing directory still answers 401 below.
  }
}
