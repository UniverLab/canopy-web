// SPDX-License-Identifier: Apache-2.0
/**
 * Short-lived TURN credentials for room members only. A session cookie
 * mints for its own room only when that room holds a connected host that
 * passed token verification, or for another room named by `?owner=` when
 * the caller is an admitted guest there and that room holds a connected
 * host. A host bearer mints only while its own room holds a paired device
 * and a connected host. A device socket alone mints nothing.
 * The per-uid grant counter lives in the room Durable Object, so restarts
 * and fresh isolates share it. The credentials come from Cloudflare's
 * TURN API and are never stored.
 */
import {
  RevocationUnavailableError,
  sessionCookieValue,
  verifySessionDetailed,
  type RevokedKV,
} from "./auth.js";
import { UpstreamError, verifyHostToken } from "./github.js";
import {
  rateLimited,
  recordFailure,
  type HostRateLimitNamespace,
} from "./host-rate-limit.js";
import { TURN_GRANT_PATH, TURN_PROBE_PATH } from "./room.js";
import { parseOwnerParam, type TurnProbeResult } from "./room-turn.js";
import type { RoomNamespace, RoomStub } from "./ws.js";
import { isOriginAllowed, parseAllowedOrigins } from "./origin.js";
import { applySecurityHeaders } from "./protocol.js";

/** The secrets the TURN route needs; absent means 500, never a guess. */
export interface TurnEnv {
  SESSION_SECRET?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  USER_ROOM?: RoomNamespace;
  ALLOWED_ORIGINS?: string;
  SESSION_REVOKED?: RevokedKV;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  HOST_RATE_LIMIT?: HostRateLimitNamespace;
}

/** Credential lifetime requested from Cloudflare, in seconds (four hours). */
export const TURN_TTL_S = 14400;

const BEARER_PATTERN = /^Bearer (.+)$/;

function json(body: unknown, status: number, retryAfter?: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  if (retryAfter !== undefined) {
    headers.set("retry-after", String(retryAfter));
  }
  return new Response(JSON.stringify(body), { status, headers });
}

/** A verified caller, keyed by the uid the quota counts. `via` decides the bearer half of the missing-Origin bypass. */
interface TurnCaller {
  uid: number;
  login: string;
  via: "session" | "bearer";
}

/** Room membership and host presence for a TURN caller. Errors mean no. */
async function probeTurnRoom(
  stub: RoomStub,
  uid: number,
  login: string,
): Promise<TurnProbeResult> {
  const none: TurnProbeResult = { inRoom: false, hasPairedDevice: false, hasHost: false };
  try {
    const params = new URLSearchParams({ uid: String(uid), login });
    const response = await stub.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?${params}`));
    if (!response.ok) {
      return none;
    }
    const parsed = (await response.json()) as Record<string, unknown>;
    return {
      inRoom: parsed["inRoom"] === true,
      hasPairedDevice: parsed["hasPairedDevice"] === true,
      hasHost: parsed["hasHost"] === true,
    };
  } catch {
    return none;
  }
}

/** Whether `uid` already spent its grants window in the room; errors mean yes. */
async function turnLimited(stub: RoomStub, uid: number): Promise<boolean> {
  try {
    const response = await stub.fetch(
      new Request(`https://user-room${TURN_GRANT_PATH}?uid=${uid}`),
    );
    if (!response.ok) {
      return true;
    }
    const parsed = (await response.json()) as Record<string, unknown>;
    return parsed["limited"] !== false;
  } catch {
    return true;
  }
}

/** Record one granted mint for `uid`; failures never block the mint. */
async function recordTurnGrant(stub: RoomStub, uid: number): Promise<void> {
  try {
    await stub.fetch(new Request(`https://user-room${TURN_GRANT_PATH}?uid=${uid}`, { method: "POST" }));
  } catch {
    // Best effort: the credentials are already minted below.
  }
}

/** What the bearer half of the caller check found; the session path only ever yields a caller. */
type CallerResult =
  | { kind: "ok"; caller: TurnCaller }
  | { kind: "unauth" }
  | { kind: "upstream" }
  | { kind: "limited"; retryAfter: number };

/**
 * Either a valid session cookie or a verified host token names a caller.
 * The session wins when both verify: a browser carrying both is still a
 * browser, and must prove its origin. The bearer half mirrors the host
 * door: a spent address answers limited without asking GitHub, a GitHub
 * outage answers upstream, and only a rejection counts one failure.
 */
async function verifiedCaller(
  req: Request,
  env: TurnEnv,
  fetchImpl: typeof fetch,
): Promise<CallerResult> {
  const sessionSecret = env.SESSION_SECRET;
  if (sessionSecret) {
    const value = sessionCookieValue(req);
    if (value) {
      // A revocation read failure propagates: handleTurn answers 503
      // instead of falling through to the bearer check.
      const session = await verifySessionDetailed(
        value,
        sessionSecret,
        Math.floor(Date.now() / 1000),
        env.SESSION_REVOKED,
      );
      if (session !== null) {
        return { kind: "ok", caller: { uid: session.uid, login: session.login, via: "session" } };
      }
    }
  }
  const authorization = req.headers.get("authorization");
  const bearer = authorization === null ? null : BEARER_PATTERN.exec(authorization);
  if (bearer === null) {
    return { kind: "unauth" };
  }
  const ip = req.headers.get("CF-Connecting-IP");
  if (ip !== null && env.HOST_RATE_LIMIT !== undefined) {
    const brake = await rateLimited(env.HOST_RATE_LIMIT, ip);
    if (brake.limited) {
      return { kind: "limited", retryAfter: brake.retryAfter };
    }
  }
  let user;
  try {
    user = await verifyHostToken(bearer[1] as string, env, fetchImpl);
  } catch (error) {
    if (error instanceof UpstreamError) {
      return { kind: "upstream" };
    }
    throw error;
  }
  if (user === null) {
    if (ip !== null && env.HOST_RATE_LIMIT !== undefined) {
      await recordFailure(env.HOST_RATE_LIMIT, ip);
    }
    return { kind: "unauth" };
  }
  return { kind: "ok", caller: { uid: user.id, login: user.login, via: "bearer" } };
}

/** Mint TURN credentials: upstream entries plus Cloudflare STUN. */
export async function handleTurn(
  req: Request,
  env: TurnEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const keyId = env.TURN_KEY_ID;
  const apiToken = env.TURN_KEY_API_TOKEN;
  if (!env.SESSION_SECRET || !keyId || !apiToken || !env.USER_ROOM) {
    return json({ error: "misconfigured" }, 500);
  }
  let outcome;
  try {
    outcome = await verifiedCaller(req, env, fetchImpl);
  } catch (error) {
    if (error instanceof RevocationUnavailableError) {
      return json({ error: "revocation_unavailable" }, 503);
    }
    throw error;
  }
  if (outcome.kind === "limited") {
    return json({ error: "rate_limited" }, 429, outcome.retryAfter);
  }
  if (outcome.kind === "upstream") {
    return json({ error: "upstream" }, 503, 30);
  }
  if (outcome.kind === "unauth") {
    return json({ error: "unauthorized" }, 401);
  }
  const caller = outcome.caller;
  const origin = req.headers.get("origin");
  // Browsers never send Origin on a same-origin GET, so a missing Origin
  // with Sec-Fetch-Site: same-origin is the browser itself — a forbidden
  // header a web attacker cannot spoof. Anything else without an Origin
  // stays rejected, verified host credentials excepted.
  const sameOriginFetch = req.headers.get("sec-fetch-site") === "same-origin";
  if (
    origin === null
      ? caller.via !== "bearer" && !sameOriginFetch
      : !isOriginAllowed(origin, parseAllowedOrigins(env.ALLOWED_ORIGINS))
  ) {
    return json({ error: "forbidden_origin" }, 403);
  }
  const rooms = env.USER_ROOM;
  if (rooms === undefined) {
    return json({ error: "misconfigured" }, 500);
  }
  const owner = parseOwnerParam(new URL(req.url));
  const targetRoom =
    caller.via === "session" && owner !== null && owner !== caller.uid ? owner : caller.uid;
  const stub = rooms.get(rooms.idFromName(String(targetRoom)));
  const membership = await probeTurnRoom(stub, caller.uid, caller.login);
  if (caller.via === "session" && (!membership.inRoom || !membership.hasHost)) {
    return json({ error: "not_in_room" }, 403);
  }
  if (caller.via === "bearer" && (!membership.hasPairedDevice || !membership.hasHost)) {
    return json({ error: "no_paired_device" }, 403);
  }
  if (await turnLimited(stub, caller.uid)) {
    return json({ error: "rate_limited" }, 429);
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ttl: TURN_TTL_S }),
      },
    );
  } catch {
    return json({ error: "turn_unavailable" }, 502);
  }
  if (!response.ok) {
    return json({ error: "turn_unavailable" }, 502);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return json({ error: "turn_unavailable" }, 502);
  }
  const upstream = (parsed as Record<string, unknown>)?.["iceServers"];
  if (!Array.isArray(upstream)) {
    return json({ error: "turn_unavailable" }, 502);
  }
  await recordTurnGrant(stub, caller.uid);
  return json(
    { iceServers: [...upstream, { urls: "stun:stun.cloudflare.com:3478" }], ttl: TURN_TTL_S },
    200,
  );
}
