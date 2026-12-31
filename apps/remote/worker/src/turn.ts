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
import {
  parseOwnerParam,
  resetAtMs,
  utcDayKey,
  type TurnProbeResult,
} from "./room-turn.js";
import {
  checkDailyGrant,
  parseDailyLimits,
  releaseDailyGrant,
  turnCallerKey,
  type TurnCallerVia,
  type TurnDailyNamespace,
} from "./turn-daily.js";
import { INTERNAL_NOTIFY_PATH } from "./room-notify.js";
import { TURN_ISSUED_PATH, normalizeDevice } from "./room-turn-credentials.js";
import type { RoomNamespace, RoomStub } from "./ws.js";
import { isOriginAllowed, parseAllowedOrigins } from "./origin.js";
import { applySecurityHeaders } from "./protocol.js";

/** The secrets the TURN route needs; absent means 500, never a guess. */
export interface TurnEnv {
  SESSION_SECRET?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  USER_ROOM?: RoomNamespace;
  TURN_DAILY?: TurnDailyNamespace;
  /** Deploy overrides for the daily caps; the documented defaults apply when absent or malformed. */
  TURN_DAILY_MAX?: string;
  TURN_DAILY_PER_ACCOUNT_MAX?: string;
  /** GitHub login the 80% alert notifies; empty disables the push (the log still fires). */
  TURN_ALERT_LOGIN?: string;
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

/**
 * A verified caller, keyed by the uid the quota counts. `via` decides the
 * bearer half of the missing-Origin bypass. A session caller carries its
 * cookie's `jti` and expiry, so the credentials it is issued can be revoked
 * when that session signs out.
 */
interface TurnCaller {
  uid: number;
  login: string;
  via: "session" | "bearer";
  jti?: string;
  exp?: number;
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

/** One /turn outcome for the log: how the daily budget treated the request. */
export type TurnOutcome =
  | "refused_hourly"
  | "refused_unavailable"
  | "refused_daily"
  | "refused_per_account"
  | "released_aborted"
  | "released_upstream"
  | "granted_counted"
  | "granted_repeat";

/**
 * One JSON line per /turn outcome: the UTC time, the account uid, how it
 * authenticated (host bearer or browser session, with the device id when
 * one was declared), the outcome, and the account's count for the day
 * after the outcome (null when nothing was counted). Never a token, a
 * credential, a username of a credential, a login or an IP address.
 */
export function logTurnOutcome(
  uid: number,
  via: TurnCallerVia,
  device: string,
  outcome: TurnOutcome,
  accountCount: number | null,
): void {
  console.warn(
    JSON.stringify({
      event: "turn_outcome",
      at: new Date(Date.now()).toISOString(),
      uid,
      via,
      ...(device === "" ? {} : { deviceId: device }),
      outcome,
      accountCount,
    }),
  );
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
        return {
          kind: "ok",
          caller: { uid: session.uid, login: session.login, via: "session", jti: session.jti, exp: session.exp },
        };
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
  const device =
    caller.via === "session" ? normalizeDevice(new URL(req.url).searchParams.get("device_id")) : "";
  const via: TurnCallerVia = caller.via === "bearer" ? "host" : "browser";
  const callerKey = turnCallerKey(caller.uid, via, device);
  if (await turnLimited(stub, caller.uid)) {
    logTurnOutcome(caller.uid, via, device, "refused_hourly", null);
    return json({ error: "rate_limited" }, 429);
  }
  // The service-wide daily budget, checked before minting so a refusal
  // records and mints nothing. A repeat from the same caller within five
  // minutes mints fresh credentials but is not counted again. The hourly
  // window above is unchanged.
  const limits = parseDailyLimits(env.TURN_DAILY_MAX, env.TURN_DAILY_PER_ACCOUNT_MAX);
  const nowMs = Date.now();
  if (env.TURN_DAILY === undefined) {
    logTurnOutcome(caller.uid, via, device, "refused_unavailable", null);
    return json({ error: "daily_limited", resetAt: resetAtMs(nowMs) }, 503);
  }
  const daily = await checkDailyGrant(env.TURN_DAILY, caller.uid, limits, nowMs, callerKey);
  if (daily.limited) {
    if (daily.unavailable) {
      logTurnOutcome(caller.uid, via, device, "refused_unavailable", null);
      return json({ error: "daily_limited", resetAt: daily.resetAt }, 503);
    }
    logTurnOutcome(
      caller.uid,
      via,
      device,
      daily.scope === "daily" ? "refused_daily" : "refused_per_account",
      daily.accountCount ?? null,
    );
    return json(
      { error: daily.scope === "daily" ? "daily_limited" : "per_account_limited", resetAt: daily.resetAt },
      429,
    );
  }
  const counted = daily.counted ?? true;
  const day = utcDayKey(nowMs);
  // Release a counted grant when the mint never reaches a waiting caller;
  // a repeat was never counted, so it answers the running count untouched.
  const release = async (): Promise<number | null> => {
    if (!counted) {
      return daily.accountCount ?? null;
    }
    const refunded = await releaseDailyGrant(
      env.TURN_DAILY as TurnDailyNamespace,
      caller.uid,
      day,
      daily.alertDue,
      callerKey,
      daily.prevLastCounted,
      nowMs,
    );
    // A failed refund cannot reveal the post-release account count. In
    // particular, another caller may have changed it since this reservation.
    return refunded;
  };
  const releasedAbort = async (): Promise<Response> => {
    logTurnOutcome(caller.uid, via, device, "released_aborted", await release());
    return json({ error: "client_closed" }, 499);
  };
  const releasedUpstream = async (): Promise<Response> => {
    logTurnOutcome(caller.uid, via, device, "released_upstream", await release());
    return json({ error: "turn_unavailable" }, 502);
  };
  if (req.signal.aborted) {
    return releasedAbort();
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
        signal: req.signal,
      },
    );
  } catch {
    if (req.signal.aborted) {
      return releasedAbort();
    }
    return releasedUpstream();
  }
  if (req.signal.aborted) {
    return releasedAbort();
  }
  if (!response.ok) {
    return releasedUpstream();
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    if (req.signal.aborted) {
      return releasedAbort();
    }
    return releasedUpstream();
  }
  if (req.signal.aborted) {
    return releasedAbort();
  }
  const upstream = (parsed as Record<string, unknown>)?.["iceServers"];
  if (!Array.isArray(upstream)) {
    return releasedUpstream();
  }
  if (req.signal.aborted) {
    return releasedAbort();
  }
  await recordTurnGrant(stub, caller.uid);
  await recordIssued(rooms, caller, targetRoom, device, upstream);
  if (daily.alertDue) {
    // The day just reached 80% of the global cap: always log, and push
    // once through the operator's room when one is configured. Never
    // tokens here — only the running total and the cap.
    console.warn(
      `remote: TURN daily total ${daily.total}/${limits.totalMax} reached; resets ${new Date(daily.resetAt).toISOString()}`,
    );
    await sendDailyAlert(env, fetchImpl, daily.total, limits.totalMax, daily.resetAt, nowMs);
  }
  logTurnOutcome(
    caller.uid,
    via,
    device,
    counted ? "granted_counted" : "granted_repeat",
    daily.accountCount ?? null,
  );
  return json(
    { iceServers: [...upstream, { urls: "stun:stun.cloudflare.com:3478" }], ttl: TURN_TTL_S },
    200,
  );
}

/**
 * File the minted credentials' identifiers on the caller's own room, with
 * the session, device and owner they were issued for, so logout, device
 * removal and a guest drop can revoke them. Best effort: the credentials
 * are already minted, and a failure only means no early revocation.
 */
async function recordIssued(
  rooms: RoomNamespace,
  caller: TurnCaller,
  targetRoom: number,
  device: string,
  upstream: unknown[],
): Promise<void> {
  const ids = upstream.flatMap((entry) => {
    const username = (entry as Record<string, unknown> | null)?.["username"];
    return typeof username === "string" && username !== "" ? [username] : [];
  });
  if (ids.length === 0) {
    return;
  }
  try {
    const params = new URLSearchParams({
      ids: ids.join(","),
      exp: String(Math.floor(Date.now() / 1000) + TURN_TTL_S),
      device,
    });
    if (caller.jti !== undefined) {
      params.set("jti", caller.jti);
    }
    if (targetRoom !== caller.uid) {
      params.set("owner", String(targetRoom));
    }
    const stub = rooms.get(rooms.idFromName(String(caller.uid)));
    await stub.fetch(new Request(`https://user-room${TURN_ISSUED_PATH}?${params}`, { method: "POST" }));
  } catch {
    // Best effort: the credentials are already in the caller's hands.
  }
}

/** The operator's uid for a configured login, via GitHub's public user lookup. Best effort: null on any failure. */
async function resolveAlertUid(login: string, fetchImpl: typeof fetch): Promise<number | null> {
  try {
    const response = await fetchImpl(`https://api.github.com/users/${encodeURIComponent(login)}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "canopy-remote",
      },
    });
    if (!response.ok) {
      return null;
    }
    const parsed = (await response.json()) as Record<string, unknown>;
    const id = parsed["id"];
    return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/**
 * Fan the 80% alert into the operator's room, whose devices surface it
 * through the remote's existing owner notifications. Best effort: a
 * missing login, an unresolvable account, or a sick room only loses the
 * push — the warn above already fired.
 */
async function sendDailyAlert(
  env: TurnEnv,
  fetchImpl: typeof fetch,
  total: number,
  totalMax: number,
  resetAt: number,
  nowMs: number,
): Promise<void> {
  try {
    const login = env.TURN_ALERT_LOGIN?.trim();
    if (env.USER_ROOM === undefined || login === undefined || login === "") {
      return;
    }
    const uid = await resolveAlertUid(login, fetchImpl);
    if (uid === null) {
      return;
    }
    const room = env.USER_ROOM.get(env.USER_ROOM.idFromName(String(uid)));
    const reset = new Date(resetAt).toISOString();
    const params = new URLSearchParams({
      id: `turn-daily-${utcDayKey(nowMs)}`,
      title: "Relay TURN budget at 80%",
      body: `${total} of ${totalMax} credentials issued today; resets ${reset}.`,
      kind: "finished",
      at: String(nowMs),
    });
    await room.fetch(new Request(`https://user-room${INTERNAL_NOTIFY_PATH}?${params}`, { method: "POST" }));
  } catch {
    // The push is advisory; the log above is the durable record.
  }
}
