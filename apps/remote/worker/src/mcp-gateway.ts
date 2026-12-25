// SPDX-License-Identifier: Apache-2.0
/**
 * The Worker's half of the Remote MCP gateway (`POST /mcp`, `DELETE /mcp`).
 * It checks the bearer's shape, the body's size and media type, then hands
 * the request to the token owner's UserRoom, which authenticates the token
 * and relays the JSON-RPC call to the owner's paired host. The Worker keeps
 * no token state: the uid inside `cnpy_<uid>_<hex>` names the room.
 */
import {
  bearerToken,
  MCP_BODY_MAX_BYTES,
  MCP_INTERNAL_PATH,
  rpcError,
  tokenUid,
  unauthorized,
} from "./room-mcp.js";
import type { RoomNamespace } from "./ws.js";

/** The route the gateway serves. */
export const MCP_PATH = "/mcp";

/** The MCP protocol versions the gateway's daemon speaks (harness-canopy src/daemon/server.rs). */
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18"];

/** The headers the room needs; everything else stays at the edge. */
const FORWARDED_HEADERS = ["authorization", "content-type", "mcp-session-id"];

/** The bindings the gateway uses: the room namespace only. */
export interface McpEnv {
  USER_ROOM: RoomNamespace;
}

/** Answer `POST /mcp` or `DELETE /mcp` for the bearer's owner. */
export async function handleMcp(req: Request, env: McpEnv): Promise<Response> {
  const token = bearerToken(req);
  const uid = token === null ? null : tokenUid(token);
  if (uid === null) {
    return unauthorized();
  }
  if (req.method !== "POST") {
    return forward(req, env, uid, null);
  }
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return rpcError(null, 415, -32600, "unsupported_media_type");
  }
  if (Number(req.headers.get("content-length") ?? "0") > MCP_BODY_MAX_BYTES) {
    return rpcError(null, 413, -32600, "payload_too_large");
  }
  const payload = await req.arrayBuffer();
  if (payload.byteLength > MCP_BODY_MAX_BYTES) {
    return rpcError(null, 413, -32600, "payload_too_large");
  }
  return forward(req, env, uid, payload);
}

/** Hand the request to the owner's room, keeping only the room's headers. */
function forward(req: Request, env: McpEnv, uid: number, payload: ArrayBuffer | null): Promise<Response> {
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = req.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  const forwarded = new Request(`https://user-room${MCP_INTERNAL_PATH}`, {
    method: req.method,
    headers,
    body: payload,
  });
  return env.USER_ROOM.get(env.USER_ROOM.idFromName(String(uid))).fetch(forwarded);
}
