// SPDX-License-Identifier: Apache-2.0
/**
 * GitHub OAuth for browsers: login redirect, code exchange, signed session.
 * The GitHub token is discarded after `/user`; the browser keeps only the
 * `__Host-cr_session` cookie, an HMAC-signed {uid, login, exp, jti}. A readable
 * `cr_hint=1` cookie mirrors the session's presence so the page can decide
 * whether to probe `/auth/me` without seeing the HttpOnly session cookie.
 */
import { b64urlDecode, b64urlEncode, parseCookies, serializeCookie, timingSafeEqual } from "./codec.js";
import {
  LEGACY_SESSION_COOKIE,
  SESSION_COOKIE,
  SESSION_HINT_COOKIE,
  SESSION_LOGOUT_PATH,
  STATE_COOKIE,
  applySecurityHeaders,
} from "./protocol.js";
import { exchangeCode, fetchUser } from "./github.js";
import { isOriginAllowed, parseAllowedOrigins } from "./origin.js";

/**
 * The smallest KV surface session revocation needs. The production
 * SESSION_REVOKED binding satisfies it, and the tests inject a fake.
 */
export interface RevokedKV {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

/** The secrets the auth routes need; absent means 500, never a guess. */
export interface AuthEnv {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  SESSION_REVOKED?: RevokedKV;
}

export interface Session {
  uid: number;
  login: string;
}

/** Thrown when the SESSION_REVOKED read fails: the doors answer 503. */
export class RevocationUnavailableError extends Error {
  constructor() {
    super("revocation_unavailable");
    this.name = "RevocationUnavailableError";
  }
}

/** A verified session plus the cookie's jti and unix expiry. */
export interface DetailedSession extends Session {
  jti?: string;
  exp?: number;
}

/** Session lifetime: 30 days, in seconds. */
export const SESSION_TTL_S = 2592000;

/** OAuth state lifetime: 10 minutes, in seconds. */
const STATE_TTL_S = 600;

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(signature);
}

/** A fresh session id: 16 random bytes (128 bits), base64url. */
export function newJti(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return b64urlEncode(bytes);
}

/** Sign {uid, login, exp, jti} with SESSION_SECRET. `nowSec` is unix seconds. */
export async function signSession(
  uid: number,
  login: string,
  secret: string,
  nowSec: number,
): Promise<string> {
  const payload = b64urlEncode(
    new TextEncoder().encode(
      JSON.stringify({ uid, login, exp: nowSec + SESSION_TTL_S, jti: newJti() }),
    ),
  );
  const signature = b64urlEncode(await hmacSha256(secret, payload));
  return `${payload}.${signature}`;
}

/** A session whose signature, expiry and jti checked out, before the revocation consult. */
interface VerifiedPayload {
  uid: number;
  login: string;
  exp: number;
  jti: string;
}

/** Check the signature and the shape; null when forged, expired or malformed. */
async function verifySignature(
  value: string,
  secret: string,
  nowSec: number,
): Promise<VerifiedPayload | null> {
  const parts = value.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [payload, signature] = parts as [string, string];
  const payloadBytes = b64urlDecode(payload);
  const signatureBytes = b64urlDecode(signature);
  if (payloadBytes === null || signatureBytes === null) {
    return null;
  }
  const expected = await hmacSha256(secret, payload);
  if (!timingSafeEqual(signatureBytes, expected)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const { uid, login, exp, jti } = parsed as Record<string, unknown>;
  if (typeof uid !== "number" || !Number.isInteger(uid)) {
    return null;
  }
  if (typeof login !== "string" || login === "") {
    return null;
  }
  if (typeof exp !== "number" || !(exp > nowSec)) {
    return null;
  }
  if (typeof jti !== "string" || jti === "") {
    return null;
  }
  return { uid, login, exp, jti };
}

/**
 * Verify a session cookie, or null when it is forged, expired, malformed,
 * missing a valid string jti, or revoked — carrying the cookie's jti and
 * expiry for the device door to record on the socket. A missing, non-string
 * or empty jti is refused; a revoked jti fails unless its entry proves the
 * session already expired, so expired entries are ignored while a present
 * but unreadable entry still refuses. A SESSION_REVOKED read failure throws
 * RevocationUnavailableError instead of passing: the consult fails closed,
 * never open.
 */
export async function verifySessionDetailed(
  value: string,
  secret: string,
  nowSec: number,
  revoked?: RevokedKV,
): Promise<DetailedSession | null> {
  const payload = await verifySignature(value, secret, nowSec);
  if (payload === null) {
    return null;
  }
  if (revoked === undefined) {
    return { uid: payload.uid, login: payload.login, jti: payload.jti, exp: payload.exp };
  }
  let entry: string | null;
  try {
    entry = await revoked.get(payload.jti);
  } catch {
    throw new RevocationUnavailableError();
  }
  if (entry === null) {
    return { uid: payload.uid, login: payload.login, jti: payload.jti, exp: payload.exp };
  }
  // The entry must prove expiry: a present but unreadable value fails
  // closed, so corruption can never un-revoke a session.
  const entryExp = Number(entry);
  if (entry.trim() !== "" && Number.isFinite(entryExp) && entryExp <= nowSec) {
    return { uid: payload.uid, login: payload.login, jti: payload.jti, exp: payload.exp };
  }
  return null;
}

/**
 * Verify a session cookie, or null when it is forged, expired, malformed,
 * revoked — or when the SESSION_REVOKED read fails. The doors translate
 * that last refusal into 503 through verifySessionDetailed instead.
 */
export async function verifySession(
  value: string,
  secret: string,
  nowSec: number,
  revoked?: RevokedKV,
): Promise<Session | null> {
  let detailed: DetailedSession | null;
  try {
    detailed = await verifySessionDetailed(value, secret, nowSec, revoked);
  } catch (error) {
    if (error instanceof RevocationUnavailableError) {
      return null;
    }
    throw error;
  }
  if (detailed === null) {
    return null;
  }
  return { uid: detailed.uid, login: detailed.login };
}

/**
 * The session cookie value for this request. Prefers `__Host-cr_session`;
 * on plaintext `http:` only (local dev, where browsers cannot hold the
 * `Secure` `__Host-` cookie) falls back to the legacy `cr_session` name.
 * `https:` never accepts the legacy name.
 */
export function sessionCookieValue(req: Request): string | undefined {
  const cookies = parseCookies(req.headers.get("cookie"));
  const current = cookies[SESSION_COOKIE];
  if (current) {
    return current;
  }
  let protocol = "";
  try {
    protocol = new URL(req.url).protocol;
  } catch {
    return undefined;
  }
  if (protocol !== "http:") {
    return undefined;
  }
  return cookies[LEGACY_SESSION_COOKIE];
}

/** Fresh OAuth state: 32 random bytes, base64url. */
export function newState(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return b64urlEncode(bytes);
}

function clearStateCookie(): string {
  return serializeCookie(STATE_COOKIE, "", {
    maxAge: 0,
    path: "/auth",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
  });
}

/** The cookie that carries a sign-in's return path (an OAuth authorize request) across GitHub. */
export const RETURN_COOKIE = "cr_return";

/**
 * A return path the sign-in may send the browser back to: only the OAuth
 * authorize endpoint, as a same-site relative path. Anything else is null,
 * so the callback falls back to `/`.
 */
export function safeReturnPath(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.startsWith("/oauth/authorize?")) {
    return null;
  }
  return value.includes("\\") || value.includes("\n") ? null : value;
}

/** The return path a cookie carries, percent-decoded; undefined stays undefined. */
function decodeReturn(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function clearReturnCookie(): string {
  return serializeCookie(RETURN_COOKIE, "", { maxAge: 0, path: "/auth", httpOnly: true, secure: true, sameSite: "Lax" });
}

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

function misconfigured(): Response {
  return json({ error: "misconfigured" }, 500);
}

function oauthFailed(): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  headers.append("set-cookie", clearStateCookie());
  return new Response(JSON.stringify({ error: "oauth_failed" }), { status: 400, headers });
}

/**
 * Redirect to GitHub's authorize page (identity only: no scope) and park
 * the state in a short-lived cookie.
 */
export function handleLogin(req: Request, env: AuthEnv): Response {
  const clientId = env.GITHUB_CLIENT_ID;
  if (!clientId) {
    return misconfigured();
  }
  const state = newState();
  const location =
    "https://github.com/login/oauth/authorize" +
    `?client_id=${encodeURIComponent(clientId)}&state=${encodeURIComponent(state)}&allow_signup=false`;
  const headers = applySecurityHeaders(new Headers({ location }));
  headers.append(
    "set-cookie",
    serializeCookie(STATE_COOKIE, state, {
      maxAge: STATE_TTL_S,
      path: "/auth",
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    }),
  );
  const giveBack = safeReturnPath(new URL(req.url).searchParams.get("return"));
  if (giveBack !== null) {
    headers.append(
      "set-cookie",
      serializeCookie(RETURN_COOKIE, encodeURIComponent(giveBack), {
        maxAge: STATE_TTL_S,
        path: "/auth",
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      }),
    );
  }
  return new Response(null, { status: 302, headers });
}

/** Exchange the code, fetch the user, discard the token, set the session. */
export async function handleCallback(
  req: Request,
  env: AuthEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const clientId = env.GITHUB_CLIENT_ID;
  const clientSecret = env.GITHUB_CLIENT_SECRET;
  const sessionSecret = env.SESSION_SECRET;
  if (!clientId || !clientSecret || !sessionSecret) {
    return misconfigured();
  }
  const url = new URL(req.url);
  const cookies = parseCookies(req.headers.get("cookie"));
  const state = url.searchParams.get("state");
  const cookieState = cookies[STATE_COOKIE];
  if (
    url.searchParams.get("error") !== null ||
    url.searchParams.get("code") === null ||
    !state ||
    !cookieState ||
    state !== cookieState
  ) {
    return oauthFailed();
  }
  const code = url.searchParams.get("code") as string;
  const token = await exchangeCode(code, { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret }, fetchImpl);
  if (token === null) {
    return oauthFailed();
  }
  const user = await fetchUser(token, fetchImpl);
  if (user === null) {
    return oauthFailed();
  }
  const session = await signSession(user.id, user.login, sessionSecret, Math.floor(Date.now() / 1000));
  const giveBack = safeReturnPath(decodeReturn(cookies[RETURN_COOKIE]));
  const headers = applySecurityHeaders(new Headers({ location: giveBack ?? "/" }));
  headers.append("set-cookie", clearStateCookie());
  headers.append("set-cookie", clearReturnCookie());
  headers.append(
    "set-cookie",
    serializeCookie(SESSION_COOKIE, session, {
      maxAge: SESSION_TTL_S,
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    }),
  );
  headers.append(
    "set-cookie",
    serializeCookie(SESSION_HINT_COOKIE, "1", {
      maxAge: SESSION_TTL_S,
      path: "/",
      secure: true,
      sameSite: "Strict",
    }),
  );
  return new Response(null, { status: 302, headers });
}

/** The room binding handleLogout needs; structural so auth never imports the doors. */
export interface LogoutRooms {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

/** What handleLogout reads: auth plus, when present, the room binding. */
export interface LogoutEnv extends AuthEnv {
  USER_ROOM?: LogoutRooms;
}

/**
 * Revoke the session cookie and clear it. A foreign Origin is denied
 * without clearing or revoking. The revocation is best effort: a missing
 * binding, an unverifiable cookie or a KV failure still clears the cookie.
 * The caller's room is told to close that session's sockets; a room that
 * cannot be reached leaves the already-open sockets until they drop.
 */
export async function handleLogout(req: Request, env: LogoutEnv): Promise<Response> {
  if (!isOriginAllowed(req.headers.get("origin"), parseAllowedOrigins(env.ALLOWED_ORIGINS))) {
    return json({ error: "forbidden_origin" }, 403);
  }
  const revoked = env.SESSION_REVOKED;
  const sessionSecret = env.SESSION_SECRET;
  if (revoked !== undefined && sessionSecret) {
    const value = sessionCookieValue(req);
    if (value) {
      const payload = await verifySignature(value, sessionSecret, Math.floor(Date.now() / 1000));
      if (payload !== null) {
        try {
          await revoked.put(payload.jti, String(payload.exp), { expirationTtl: SESSION_TTL_S });
        } catch {
          // The cookie is still cleared below: logout never fails on KV.
        }
        await closeRevokedSockets(env, payload.uid, payload.jti);
      }
    }
  }
  const headers = applySecurityHeaders(new Headers({ location: "/" }));
  headers.append(
    "set-cookie",
    serializeCookie(SESSION_COOKIE, "", {
      maxAge: 0,
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    }),
  );
  headers.append(
    "set-cookie",
    serializeCookie(SESSION_HINT_COOKIE, "", {
      maxAge: 0,
      path: "/",
      secure: true,
      sameSite: "Strict",
    }),
  );
  return new Response(null, { status: 303, headers });
}

/**
 * Send `POST /internal/session-logout` to one room and return any unique
 * positive safe-integer owner uids reported in `guestRooms`.
 */
async function postSessionLogout(
  rooms: LogoutRooms,
  name: string,
  params: URLSearchParams,
): Promise<number[]> {
  const stub = rooms.get(rooms.idFromName(name));
  const response = await stub.fetch(
    new Request(`https://user-room${SESSION_LOGOUT_PATH}?${params}`, { method: "POST" }),
  );
  if (!response.ok) {
    return [];
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return [];
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return [];
  }
  const raw = (body as Record<string, unknown>)["guestRooms"];
  if (!Array.isArray(raw)) {
    return [];
  }
  const unique = new Set<number>();
  for (const ownerUid of raw) {
    if (typeof ownerUid === "number" && Number.isSafeInteger(ownerUid) && ownerUid > 0) {
      unique.add(ownerUid);
    }
  }
  return [...unique];
}

/**
 * Tell the caller's room — and every owner room its guest session had
 * joined — to close every socket holding `jti`. Best effort: without the
 * room binding there is nothing to tell, and a room failure never fails
 * the logout — the KV entry already refuses new doors.
 */
async function closeRevokedSockets(env: LogoutEnv, uid: number, jti: string): Promise<void> {
  const rooms = env.USER_ROOM;
  if (rooms === undefined) {
    return;
  }
  const params = new URLSearchParams({ jti });
  let guestRooms: number[];
  try {
    guestRooms = await postSessionLogout(rooms, String(uid), params);
  } catch {
    // The KV entry already refuses new doors; open sockets drop on their own.
    return;
  }
  const targets = guestRooms.filter((ownerUid) => ownerUid !== uid);
  if (targets.length === 0) {
    return;
  }
  await Promise.allSettled(
    targets.map((ownerUid) => postSessionLogout(rooms, String(ownerUid), params)),
  );
}

/** Who the session cookie says this browser is, or 401 — or 503 when the revocation set cannot be read. */
export async function handleMe(req: Request, env: AuthEnv): Promise<Response> {
  const sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret) {
    return misconfigured();
  }
  const value = sessionCookieValue(req);
  if (!value) {
    return json({ error: "unauthorized" }, 401);
  }
  let session: Session | null;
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
  return json({ login: session.login, uid: session.uid }, 200);
}
