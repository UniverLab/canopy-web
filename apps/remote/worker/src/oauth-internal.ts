// SPDX-License-Identifier: Apache-2.0
/**
 * The room half of the OAuth endpoints. The Worker parses the HTTP shape of
 * /oauth/* and forwards one JSON op per call to `POST /internal/oauth` on the
 * owner's UserRoom; this module applies it to the room's OauthStore and
 * tells the owning host, over its socket, what changed. Only token metadata
 * (id, hash, scopes, expiry) ever goes to the host, never a plaintext token.
 */
import type { GrantResult, OauthStore, TokenRecord } from "./oauth-store.js";
import { json } from "./room-frames.js";
import { findHostSocket, hasHostId } from "./room-hosts.js";
import type { RoomSocket } from "./room.js";

/** The room-internal path the Worker forwards an OAuth op to. */
export const OAUTH_INTERNAL_PATH = "/internal/oauth";

type Body = Record<string, unknown>;

const NO_STORE = { "cache-control": "no-store" };

function asBody(value: unknown): Body | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Body) : null;
}

function text(body: Body, key: string): string | null {
  const value = body[key];
  return typeof value === "string" ? value : null;
}

function textList(body: Body, key: string): string[] | null {
  const value = body[key];
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : null;
}

/** Send one relay frame to the host holding `hostId`, if it is attached. */
function sendToHost(sockets: RoomSocket[], hostId: string, body: Record<string, unknown>): void {
  const host = findHostSocket(sockets, hostId);
  if (host === null) {
    return;
  }
  try {
    host.send(JSON.stringify({ from: "relay", body }));
  } catch {
    // A socket closing mid-send is the host's loss; the token state is already saved.
  }
}

/** Tell the host about a newly minted access token: metadata only. */
function syncAccess(sockets: RoomSocket[], record: TokenRecord): void {
  sendToHost(sockets, record.host_id, {
    type: "mcp_token_sync",
    token_id: record.token_id,
    sha256_hash: record.sha256_hash,
    scopes: record.scopes,
    expires_at: record.expires_at,
    revoked: false,
  });
}

/** Tell the host an access token a family revoke ended: id only. */
function revokeAccess(sockets: RoomSocket[], record: TokenRecord): void {
  sendToHost(sockets, record.host_id, { type: "mcp_token_revoke", token_id: record.token_id });
}

/**
 * The token response for a grant, or invalid_grant. A new access token is
 * synced to its host; a refresh-token reuse tells the host about each access
 * token its family revoke ended, so the host never keeps a live record.
 */
function grantResponse(result: GrantResult, sockets: RoomSocket[]): Response {
  if (!result.ok) {
    for (const record of result.revoked ?? []) {
      revokeAccess(sockets, record);
    }
    return json({ error: result.error }, 400, NO_STORE);
  }
  syncAccess(sockets, result.access);
  return json(result.body, 200, NO_STORE);
}

/** Validate and issue one authorization code bound to a grant. */
async function issueCode(body: Body, store: OauthStore, sockets: RoomSocket[], now: number): Promise<Response> {
  const hostId = text(body, "host_id");
  const uid = body["uid"];
  const scopes = textList(body, "scopes");
  const clientId = text(body, "client_id");
  const redirectUri = text(body, "redirect_uri");
  const challenge = text(body, "code_challenge");
  if (hostId === null || typeof uid !== "number" || scopes === null || clientId === null || redirectUri === null || challenge === null) {
    return json({ error: "bad_request" }, 400);
  }
  if (!hasHostId(sockets, hostId)) {
    return json({ error: "unknown_host" }, 400);
  }
  const code = await store.issueCode({
    uid,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    host_id: hostId,
    scopes,
    now,
  });
  return json({ code }, 200, NO_STORE);
}

/**
 * Apply one Worker op to the room's OAuth state. The caller saves the room
 * afterwards, because every op may have changed what is persisted.
 */
export async function handleOauthRequest(request: Request, store: OauthStore, sockets: RoomSocket[]): Promise<Response> {
  let body: Body | null;
  try {
    body = asBody(JSON.parse(await request.text()));
  } catch {
    body = null;
  }
  if (body === null) {
    return json({ error: "bad_request" }, 400);
  }
  const now = Math.floor(Date.now() / 1000);
  switch (body["op"]) {
    case "check_host":
      return json({ ok: hasHostId(sockets, text(body, "host_id") ?? "") }, 200);
    case "issue_code":
      return await issueCode(body, store, sockets, now);
    case "exchange": {
      const result = await store.exchangeCode({
        code: text(body, "code") ?? "",
        client_id: text(body, "client_id") ?? "",
        redirect_uri: text(body, "redirect_uri") ?? "",
        code_verifier: text(body, "code_verifier") ?? "",
        now,
      });
      return grantResponse(result, sockets);
    }
    case "refresh": {
      const result = await store.refresh({
        refresh_token: text(body, "refresh_token") ?? "",
        client_id: text(body, "client_id") ?? "",
        now,
      });
      return grantResponse(result, sockets);
    }
    case "revoke": {
      const revoked = await store.revoke({ token: text(body, "token") ?? "" });
      for (const record of revoked) {
        sendToHost(sockets, record.host_id, { type: "mcp_token_revoke", token_id: record.token_id });
      }
      return json({}, 200, NO_STORE);
    }
    default:
      return json({ error: "bad_request" }, 400);
  }
}
