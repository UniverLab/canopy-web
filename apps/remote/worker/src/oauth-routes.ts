// SPDX-License-Identifier: Apache-2.0
/**
 * The Worker's OAuth 2.1 endpoints for the Remote MCP gateway:
 *
 *   POST /oauth/register   RFC 7591 dynamic client registration (anonymous)
 *   GET  /oauth/authorize  GitHub session + consent screen
 *   POST /oauth/authorize  the consent decision: a code, 302 to redirect_uri
 *   POST /oauth/token      authorization_code (PKCE S256) and refresh_token
 *   POST /oauth/revoke     RFC 7009 revocation; always answers 200
 *
 * The Worker checks the HTTP shape, the client's signature and the session.
 * Codes and tokens are state, so each op is forwarded to the owner's
 * UserRoom (`POST /internal/oauth`, see oauth-internal.ts), named by the uid
 * the caller's session or token carries.
 */
import { sessionCookieValue, verifySession, type AuthEnv } from "./auth.js";
import { MCP_SCOPES } from "./agent-files.js";
import { OAUTH_INTERNAL_PATH } from "./oauth-internal.js";
import {
  CLIENT_GRANT_TYPES,
  issueClientId,
  macText,
  parseClientMetadata,
  REDIRECT_URI_MAX,
  verifyClientId,
  verifyMac,
  type ClientMetadata,
} from "./oauth-client.js";
import { parseToken } from "./oauth-tokens.js";
import { applySecurityHeaders } from "./protocol.js";
import { json } from "./room-frames.js";
import type { RoomNamespace } from "./ws.js";

/** The bindings the OAuth endpoints use: the session secrets and the room namespace. */
export interface OauthEnv extends AuthEnv {
  USER_ROOM: RoomNamespace;
}

/** The parameters of one authorization request, validated for shape only. */
export interface AuthorizeParams {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  host_id: string;
  state: string | null;
  scopes: string[];
}

const NO_STORE = { "cache-control": "no-store" };
/** The largest body an `/oauth/*` POST may carry. */
export const OAUTH_BODY_MAX_BYTES = 16384;

function oauthError(status: number, error: string): Response {
  return json({ error }, status, NO_STORE);
}

/** A POST body as text, or null when it is over the 16 KiB limit. */
async function readBounded(req: Request): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? "0") > OAUTH_BODY_MAX_BYTES) {
    return null;
  }
  const text = await req.text();
  return new TextEncoder().encode(text).length > OAUTH_BODY_MAX_BYTES ? null : text;
}

/** The 413 for an oversized body, answered before any state is read. */
function tooLarge(): Response {
  return oauthError(413, "invalid_request");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** The room's answer to one op, as a parsed JSON body (or null). */
async function callRoom(env: OauthEnv, uid: number, op: Record<string, unknown>): Promise<Response> {
  const request = new Request(`https://user-room${OAUTH_INTERNAL_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...op, uid }),
  });
  return env.USER_ROOM.get(env.USER_ROOM.idFromName(String(uid))).fetch(request);
}

/** The authorization request's parameters, or an RFC 6749 error code. */
export function readAuthorizeParams(source: URLSearchParams): AuthorizeParams | string {
  const clientId = source.get("client_id");
  const redirectUri = source.get("redirect_uri");
  const challenge = source.get("code_challenge");
  const hostId = source.get("host_id");
  if (source.get("response_type") !== "code" || source.get("code_challenge_method") !== "S256") {
    return "invalid_request";
  }
  if (!clientId || !redirectUri || !challenge || !hostId) {
    return "invalid_request";
  }
  if (redirectUri.length > REDIRECT_URI_MAX) {
    return "invalid_redirect_uri";
  }
  const requested = (source.get("scope") ?? "read").split(" ").filter((scope) => scope !== "");
  const scopes = requested.filter((scope) => (MCP_SCOPES as readonly string[]).includes(scope));
  return {
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    host_id: hostId,
    state: source.get("state") || null,
    scopes: scopes.length > 0 ? scopes : ["read"],
  };
}

/** The signed-in uid of the request's session cookie, or null. */
async function sessionUid(req: Request, env: OauthEnv): Promise<number | null> {
  const value = sessionCookieValue(req);
  if (!value || !env.SESSION_SECRET) {
    return null;
  }
  const session = await verifySession(value, env.SESSION_SECRET, Math.floor(Date.now() / 1000), env.SESSION_REVOKED);
  return session?.uid ?? null;
}

/** The text a consent MAC covers: the parameters and the signed-in user, canonically. */
function consentText(uid: number, params: AuthorizeParams): string {
  const canonical = JSON.stringify([
    uid,
    params.client_id,
    params.redirect_uri,
    params.code_challenge,
    params.host_id,
    params.state ?? "",
    params.scopes.join(" "),
  ]);
  return `consent:${canonical}`;
}

/** The MAC that binds a consent form to its parameters and the signed-in user. */
function consentMac(secret: string, uid: number, params: AuthorizeParams): Promise<string> {
  return macText(secret, consentText(uid, params));
}

/** The consent page: the request's parameters as hidden fields plus a MAC. */
function consentPage(client: ClientMetadata, params: AuthorizeParams, mac: string): Response {
  const hidden = {
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    code_challenge: params.code_challenge,
    code_challenge_method: "S256",
    response_type: "code",
    host_id: params.host_id,
    state: params.state ?? "",
    scope: params.scopes.join(" "),
    sig: mac,
  };
  const fields = Object.entries(hidden)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");
  const name = escapeHtml(client.name || "An AI client");
  const html = [
    "<!doctype html><meta charset=\"utf-8\"><title>Authorize Canopy remote</title>",
    `<h1>${name} wants access to your Canopy host</h1>`,
    `<p>It asks for: ${escapeHtml(params.scopes.join(", "))}.</p>`,
    `<form method="post" action="/oauth/authorize">${fields}`,
    `<button name="decision" value="approve">Allow</button>`,
    `<button name="decision" value="deny">Deny</button></form>`,
  ].join("");
  const headers = applySecurityHeaders(new Headers({ "content-type": "text/html; charset=utf-8", ...NO_STORE }));
  return new Response(html, { status: 200, headers });
}

/** Validate the client and its redirect URI; the error is the response to send. */
async function checkClient(params: AuthorizeParams, secret: string): Promise<ClientMetadata | Response> {
  const client = await verifyClientId(params.client_id, secret);
  if (client === null) {
    return oauthError(400, "invalid_client");
  }
  if (!client.redirect_uris.includes(params.redirect_uri)) {
    return oauthError(400, "invalid_redirect_uri");
  }
  return client;
}

/** POST /oauth/register: RFC 7591 registration. Every client is public. */
export async function handleRegister(req: Request, env: OauthEnv): Promise<Response> {
  if (!env.SESSION_SECRET) {
    return oauthError(500, "server_error");
  }
  const raw = await readBounded(req);
  if (raw === null) {
    return tooLarge();
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return oauthError(400, "invalid_client_metadata");
  }
  const metadata = parseClientMetadata(body);
  if (typeof metadata === "string") {
    return oauthError(400, metadata);
  }
  const clientId = await issueClientId(metadata, env.SESSION_SECRET);
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: metadata.name,
      redirect_uris: metadata.redirect_uris,
      token_endpoint_auth_method: "none",
      grant_types: [...CLIENT_GRANT_TYPES],
      response_types: ["code"],
    },
    201,
    NO_STORE,
  );
}

/** GET /oauth/authorize: the consent page, for a signed-in user and one of their hosts. */
export async function handleAuthorizeGet(req: Request, env: OauthEnv): Promise<Response> {
  if (!env.SESSION_SECRET) {
    return oauthError(500, "server_error");
  }
  const params = readAuthorizeParams(new URL(req.url).searchParams);
  if (typeof params === "string") {
    return oauthError(400, params);
  }
  const client = await checkClient(params, env.SESSION_SECRET);
  if (client instanceof Response) {
    return client;
  }
  const uid = await sessionUid(req, env);
  if (uid === null) {
    // Sign in with GitHub first; the callback sends the browser back to this authorize request.
    const url = new URL(req.url);
    const login = `/auth/login?return=${encodeURIComponent(`${url.pathname}${url.search}`)}`;
    return new Response(null, { status: 302, headers: applySecurityHeaders(new Headers({ location: login })) });
  }
  const hostCheck = await callRoom(env, uid, { op: "check_host", host_id: params.host_id });
  const hostState = (await hostCheck.json()) as { ok?: boolean };
  if (hostState.ok !== true) {
    return oauthError(400, "unknown_host");
  }
  const mac = await consentMac(env.SESSION_SECRET, uid, params);
  return consentPage(client, params, mac);
}

/** The redirect to the client, carrying the code (or the refusal) and the state. */
function clientRedirect(params: AuthorizeParams, query: Record<string, string>): Response {
  const location = new URL(params.redirect_uri);
  for (const [name, value] of Object.entries(query)) {
    location.searchParams.set(name, value);
  }
  if (params.state !== null) {
    location.searchParams.set("state", params.state);
  }
  return new Response(null, { status: 302, headers: applySecurityHeaders(new Headers({ location: location.toString() })) });
}

/** POST /oauth/authorize: the signed-in user's decision. Approve issues a code; deny refuses. */
export async function handleAuthorizePost(req: Request, env: OauthEnv): Promise<Response> {
  if (!env.SESSION_SECRET) {
    return oauthError(500, "server_error");
  }
  const raw = await readBounded(req);
  if (raw === null) {
    return tooLarge();
  }
  const form = new URLSearchParams(raw);
  const params = readAuthorizeParams(form);
  if (typeof params === "string") {
    return oauthError(400, params);
  }
  const client = await checkClient(params, env.SESSION_SECRET);
  if (client instanceof Response) {
    return client;
  }
  const uid = await sessionUid(req, env);
  if (uid === null) {
    return oauthError(401, "login_required");
  }
  if (!(await verifyMac(env.SESSION_SECRET, consentText(uid, params), form.get("sig") ?? ""))) {
    return oauthError(400, "invalid_consent");
  }
  if (form.get("decision") !== "approve") {
    return clientRedirect(params, { error: "access_denied" });
  }
  const issued = await callRoom(env, uid, {
    op: "issue_code",
    client_id: params.client_id,
    client_name: client.name,
    redirect_uri: params.redirect_uri,
    code_challenge: params.code_challenge,
    host_id: params.host_id,
    scopes: params.scopes,
  });
  if (!issued.ok) {
    return oauthError(400, "unknown_host");
  }
  const { code } = (await issued.json()) as { code: string };
  return clientRedirect(params, { code });
}

/**
 * POST /oauth/token. A code redeems once with its PKCE verifier; a refresh
 * token rotates. The room answers the token response or invalid_grant.
 */
export async function handleToken(req: Request, env: OauthEnv): Promise<Response> {
  if (!env.SESSION_SECRET) {
    return oauthError(500, "server_error");
  }
  const raw = await readBounded(req);
  if (raw === null) {
    return tooLarge();
  }
  const form = new URLSearchParams(raw);
  const clientId = form.get("client_id") ?? "";
  if ((await verifyClientId(clientId, env.SESSION_SECRET)) === null) {
    return oauthError(401, "invalid_client");
  }
  const grant = form.get("grant_type");
  if (grant === "authorization_code") {
    const code = form.get("code") ?? "";
    const parsed = parseToken(code);
    if (parsed === null || parsed.kind !== "oc") {
      return oauthError(400, "invalid_grant");
    }
    const redirectUri = form.get("redirect_uri") ?? "";
    if (redirectUri.length > REDIRECT_URI_MAX) {
      return oauthError(400, "invalid_redirect_uri");
    }
    return callRoom(env, parsed.uid, {
      op: "exchange",
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: form.get("code_verifier") ?? "",
    });
  }
  if (grant === "refresh_token") {
    const refresh = form.get("refresh_token") ?? "";
    const parsed = parseToken(refresh);
    if (parsed === null || parsed.kind !== "rt") {
      return oauthError(400, "invalid_grant");
    }
    return callRoom(env, parsed.uid, { op: "refresh", refresh_token: refresh, client_id: clientId });
  }
  return oauthError(400, "unsupported_grant_type");
}

/**
 * POST /oauth/revoke (RFC 7009). Always answers 200, whether or not the
 * token was known, so the answer reveals nothing about a token.
 */
export async function handleRevoke(req: Request, env: OauthEnv): Promise<Response> {
  const raw = await readBounded(req);
  if (raw === null) {
    return tooLarge();
  }
  const form = new URLSearchParams(raw);
  const token = form.get("token") ?? "";
  const parsed = parseToken(token);
  if (parsed !== null && (parsed.kind === "oa" || parsed.kind === "rt") && env.SESSION_SECRET) {
    await callRoom(env, parsed.uid, { op: "revoke", token });
  }
  return new Response(null, { status: 200, headers: applySecurityHeaders(new Headers(NO_STORE)) });
}
