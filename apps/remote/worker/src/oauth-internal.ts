// SPDX-License-Identifier: Apache-2.0
/**
 * The room half of the OAuth endpoints. The Worker parses the HTTP shape of
 * /oauth/* and forwards one JSON op per call to `POST /internal/oauth` on the
 * owner's UserRoom; this module applies it to the room's OauthStore and
 * tells the owning host, over its socket, which grants are live now
 * (`mcp_grant_sync`). Only grant metadata (id, client name, scopes, expiry)
 * ever goes to the host, never a plaintext token.
 */
import type { GrantResult, OauthStore } from "./oauth-store.js";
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

/** The `mcp_grant_sync` body: every live grant bound to `hostId`, replacing its previous list. */
export function grantSyncBody(store: OauthStore, hostId: string, now: number): Record<string, unknown> {
  return { type: "mcp_grant_sync", grants: store.liveGrants(hostId, now) };
}

/** Send `mcp_grant_sync` to each host whose grants changed since the last call. */
export function sendChangedGrants(store: OauthStore, sockets: RoomSocket[], now: number): void {
  for (const hostId of store.takeChangedHosts()) {
    sendToHost(sockets, hostId, grantSyncBody(store, hostId, now));
  }
}

/** The token response for a grant, or invalid_grant. */
function grantResponse(result: GrantResult): Response {
  if (!result.ok) {
    return json({ error: result.error }, 400, NO_STORE);
  }
  return json(result.body, 200, NO_STORE);
}

/** Validate and issue one authorization code bound to a grant. */
async function issueCode(body: Body, store: OauthStore, sockets: RoomSocket[], now: number): Promise<Response> {
  const hostId = text(body, "host_id");
  const uid = body["uid"];
  const scopes = textList(body, "scopes");
  const clientId = text(body, "client_id");
  const clientName = text(body, "client_name") ?? "";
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
    client_name: clientName,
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
 * afterwards only when the store is dirty (see takeDirty); the hosts whose
 * grants changed are told here.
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
  const response = await dispatchOp(body, store, sockets, now);
  sendChangedGrants(store, sockets, now);
  return response;
}

/** The answer to one parsed op; state changes are marked on the store. */
async function dispatchOp(body: Body, store: OauthStore, sockets: RoomSocket[], now: number): Promise<Response> {
  switch (body["op"]) {
    case "check_host":
      return json({ ok: hasHostId(sockets, text(body, "host_id") ?? "") }, 200);
    case "issue_code":
      return await issueCode(body, store, sockets, now);
    case "exchange":
      return grantResponse(
        await store.exchangeCode({
          code: text(body, "code") ?? "",
          client_id: text(body, "client_id") ?? "",
          redirect_uri: text(body, "redirect_uri") ?? "",
          code_verifier: text(body, "code_verifier") ?? "",
          now,
        }),
      );
    case "refresh":
      return grantResponse(
        await store.refresh({
          refresh_token: text(body, "refresh_token") ?? "",
          client_id: text(body, "client_id") ?? "",
          now,
        }),
      );
    case "revoke":
      await store.revoke({ token: text(body, "token") ?? "" });
      return json({}, 200, NO_STORE);
    default:
      return json({ error: "bad_request" }, 400);
  }
}
