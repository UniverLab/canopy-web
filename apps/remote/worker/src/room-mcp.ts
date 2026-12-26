// SPDX-License-Identifier: Apache-2.0
/**
 * The Remote MCP gateway's room half. Each user's UserRoom holds the bearer
 * tokens its paired hosts synced (`mcp_token_sync` / `mcp_token_revoke`,
 * host sockets only), authenticates `POST /mcp` against them with a
 * constant-time hash compare, and correlates every call with the owning
 * host: an `mcp_req` goes down the host socket, the matching `mcp_res`
 * comes back up and answers the HTTP caller. Only the hash of a token is
 * stored; the plaintext never leaves the caller and the host.
 *
 * Pending calls, rate counters and closed sessions live in memory: a
 * pending call dies with its socket, and the rate windows restart after an
 * eviction, which only makes the limits looser for a minute.
 */
import { sha256Hex } from "./codec.js";
import { ORIGIN } from "./agent-files.js";
import { handleOauthRequest } from "./oauth-internal.js";
import { OauthStore, type OauthAccess } from "./oauth-store.js";
import { applySecurityHeaders } from "./protocol.js";
import { json, parseUid } from "./room-frames.js";
import { findHostSocket } from "./room-hosts.js";
import type { RoomSocket } from "./room.js";

/** The room-internal path the Worker forwards an MCP request to. */
export const MCP_INTERNAL_PATH = "/internal/mcp";
/** How long a call waits for its host's `mcp_res` before a 504. */
export const MCP_TIMEOUT_MS = 32000;
/** The largest `mcp_res` a host may send: a reply can reach 512 KiB. */
export const MCP_RES_MAX_BYTES = 589824;
/** The largest HTTP body `POST /mcp` accepts. */
export const MCP_BODY_MAX_BYTES = 262144;
/** The storage key holding the synced token records. */
export const MCP_TOKENS_KEY = "mcpTokens";

/** The most tokens one `mcp_token_sync` may carry. */
export const MCP_SYNC_MAX = 100;
/** Reply statuses that never carry a body. */
const NO_BODY_STATUSES = new Set([204, 205, 304]);

const MCP_RATE_MAX = 60;
const MCP_RATE_WINDOW_MS = 60000;
const MCP_INFLIGHT_MAX = 10;
const MCP_CLOSED_MAX = 256;
/** A host-minted `cnpy_<uid>_<hex>` or an OAuth access token `cnpy_oa_<uid>_<hex>`. */
const MCP_TOKEN_PATTERN = /^cnpy_(?:oa_)?([1-9][0-9]*)_[0-9a-f]{64}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

/** One synced host token: its hash, the host that minted it and its limits. */
export interface McpTokenRecord {
  /** Always "host": OAuth grants live in the OauthStore. */
  origin: "host";
  token_id: string;
  sha256_hash: string;
  host_id: string;
  scopes: string[];
  /** Unix seconds, or null for a token that never expires. */
  expires_at: number | null;
  revoked: boolean;
}

/** Who a call is made for: a host token, or the grant an OAuth access belongs to. */
export type CallerGrant = Pick<McpTokenRecord, "token_id" | "host_id" | "scopes"> & { origin: "host" | "oauth" };

/** The `origin` values a frame may carry. */
function parseOrigin(value: unknown): "host" | "oauth" | null {
  if (value === undefined) {
    return "host";
  }
  return value === "host" || value === "oauth" ? value : null;
}

/** What a room-side handler did with a host's management frame. */
export type McpFrame = "other" | "stored" | "handled" | "rejected";

/** True for a host's `mcp_token_sync` frame, the one that announces its MCP tokens. */
export function isTokenSync(body: unknown): boolean {
  return asRecord(body)?.["type"] === "mcp_token_sync";
}

interface PendingCall {
  host_id: string;
  /** The JSON-RPC id, echoed in any error the relay answers with. */
  id: unknown;
  timer: ReturnType<typeof setTimeout>;
  resolve(response: Response): void;
}

/** The uid a `cnpy_<uid>_<64 hex>` token names, or null when malformed. */
export function tokenUid(token: string): number | null {
  const match = MCP_TOKEN_PATTERN.exec(token);
  return match === null ? null : parseUid(match[1] ?? null);
}

/** The bearer token of an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(request: Request): string | null {
  const match = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

/** The 401 every bad, expired or revoked bearer answers. */
export function unauthorized(): Response {
  const metadata = `${ORIGIN}/.well-known/oauth-protected-resource`;
  return json({ error: "unauthorized" }, 401, {
    "www-authenticate": `Bearer realm="canopy-remote-mcp", resource_metadata="${metadata}"`,
  });
}

/** A JSON-RPC 2.0 error answer carrying the request's id. */
export function rpcError(id: unknown, status: number, code: number, message: string): Response {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Equal strings compared without an early exit on the first mismatch. */
function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

/** A record's expiry as unix seconds, or null for no expiry. */
function parseExpiry(value: unknown): number | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** One record as the room stores it, or null when a field is malformed. */
function parseRecord(value: unknown): McpTokenRecord | null {
  const item = asRecord(value);
  if (item === null || typeof item["token_id"] !== "string" || typeof item["sha256_hash"] !== "string") {
    return null;
  }
  const scopes = item["scopes"];
  const expiry = parseExpiry(item["expires_at"]);
  if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string") || expiry === undefined) {
    return null;
  }
  return {
    origin: "host",
    token_id: item["token_id"],
    sha256_hash: item["sha256_hash"],
    host_id: typeof item["host_id"] === "string" ? item["host_id"] : "",
    scopes: [...scopes],
    expires_at: expiry,
    revoked: item["revoked"] === true,
  };
}

/** A host's `mcp_token_sync` token list, or null when any entry is malformed. */
function parseSyncList(value: unknown, hostId: string): McpTokenRecord[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  if (value.length > MCP_SYNC_MAX) {
    return null;
  }
  const records: McpTokenRecord[] = [];
  for (const entry of value) {
    const item = asRecord(entry);
    const hash = item?.["hash"];
    if (item === null || typeof item["token_id"] !== "string" || typeof hash !== "string" || !SHA256_HEX_PATTERN.test(hash)) {
      return null;
    }
    const record = parseRecord({
      token_id: item["token_id"],
      sha256_hash: hash,
      host_id: hostId,
      scopes: item["scopes"],
      expires_at: item["expires_at"],
      revoked: false,
    });
    if (record === null) {
      return null;
    }
    records.push(record);
  }
  return records;
}

/** A host's reply status, or 502 when it is not a usable HTTP status. */
function replyStatus(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 200 && value <= 599 ? value : 502;
}

/**
 * The host's answer as a JSON reply: a string body passes through as text.
 * 204, 205 and 304 carry no body, and neither does a 202 with a null body.
 */
function replyResponse(status: number, body: unknown): Response {
  const headers = applySecurityHeaders(new Headers({ "content-type": "application/json; charset=utf-8" }));
  if (NO_BODY_STATUSES.has(status) || (status === 202 && (body ?? null) === null)) {
    return new Response(null, { status, headers });
  }
  const text = typeof body === "string" ? body : JSON.stringify(body ?? null);
  return new Response(text, { status, headers });
}

/**
 * The part of MCP's session protocol the relay answers itself, or null for a
 * call the host must answer. A notification (no id) gets a 202 and no body: a
 * client sends `notifications/initialized` while it connects, and gives up on
 * any error. A `ping` asks only whether this endpoint is there.
 */
function answerLocally(rpc: Record<string, unknown>): Response | null {
  const method = rpc["method"];
  if (typeof method !== "string") {
    return null;
  }
  if (rpc["id"] === undefined && method.startsWith("notifications/")) {
    return replyResponse(202, null);
  }
  return method === "ping" && rpc["id"] !== undefined ? json({ jsonrpc: "2.0", id: rpc["id"], result: {} }, 200) : null;
}

/** The synced token records and the in-flight calls of one UserRoom. */
export class McpRelay {
  private tokens: McpTokenRecord[] = [];
  private readonly pending = new Map<string, PendingCall>();
  private readonly rates = new Map<string, number[]>();
  private readonly closed = new Set<string>();
  /** The OAuth codes and tokens minted for this user; `authorized` checks them too. */
  readonly oauth = new OauthStore();

  /** Load the stored records; a malformed store loads as no tokens. */
  load(stored: unknown): void {
    this.tokens = Array.isArray(stored)
      ? stored.map(parseRecord).filter((record): record is McpTokenRecord => record !== null)
      : [];
  }

  /** The records to persist: copies, so the store never shares our arrays. */
  serialize(): McpTokenRecord[] {
    return this.tokens.map((record) => ({ ...record, scopes: [...record.scopes] }));
  }

  /**
   * Apply a host's management frame. Only the sender's own tokens and grants
   * change: a sync replaces that host's set, a revoke ends one of its tokens
   * or one of its grants.
   */
  handleFrame(hostId: string, body: unknown): McpFrame {
    const frame = asRecord(body);
    if (frame === null) {
      return "other";
    }
    if (frame["type"] === "mcp_token_sync") {
      return this.syncTokens(hostId, frame["tokens"]);
    }
    if (frame["type"] === "mcp_token_revoke") {
      return this.revokeToken(hostId, parseOrigin(frame["origin"]), frame["token_id"]);
    }
    return frame["type"] === "mcp_res" ? "handled" : "other";
  }

  /**
   * True when `message` is this host's answer to a pending call: it resolves
   * the call and spends no frame budget. Anything else returns false.
   */
  acceptReply(hostId: string, message: string): boolean {
    if (new TextEncoder().encode(message).length > MCP_RES_MAX_BYTES) {
      return false;
    }
    const envelope = this.parseEnvelope(message);
    const reply = asRecord(envelope?.["body"]);
    if (envelope?.["to"] !== "room" || reply?.["type"] !== "mcp_res" || typeof reply["req_id"] !== "string") {
      return false;
    }
    const call = this.pending.get(reply["req_id"]);
    if (call === undefined || call.host_id !== hostId) {
      return false;
    }
    this.finish(reply["req_id"], replyResponse(replyStatus(reply["status"]), reply["body"]));
    return true;
  }

  /** The host's socket went away: every call it still owed fails with 503. */
  onHostGone(hostId: string): void {
    for (const [reqId, call] of this.pending) {
      if (call.host_id === hostId) {
        this.fail(reqId, 503, -32002, "host_offline_or_disconnected");
      }
    }
  }

  /** Answer one `POST /mcp` or `DELETE /mcp` for the room's own user. */
  async handleHttp(request: Request, sockets: RoomSocket[]): Promise<Response> {
    const record = await this.authorized(request);
    if (record === null) {
      return unauthorized();
    }
    if (request.method === "DELETE") {
      return this.closeSession(request);
    }
    const session = request.headers.get("mcp-session-id");
    if (session !== null && this.closed.has(session)) {
      return json({ error: "session_closed" }, 404);
    }
    return this.forward(request, record, sockets);
  }

  /** Relay one JSON-RPC body to the record's host and await its reply. */
  private async forward(request: Request, record: CallerGrant, sockets: RoomSocket[]): Promise<Response> {
    let body: unknown;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return rpcError(null, 400, -32700, "parse_error");
    }
    const rpc = asRecord(body);
    if (rpc === null) {
      return rpcError(null, 400, -32600, "invalid_request");
    }
    const id = rpc["id"] ?? null;
    if (!this.takeRate(`${record.origin}:${record.token_id}`, Date.now())) {
      return rpcError(id, 429, -32029, "rate_limited");
    }
    const local = answerLocally(rpc);
    if (local !== null) {
      return local;
    }
    const host = findHostSocket(sockets, record.host_id);
    if (host === null) {
      return rpcError(id, 503, -32002, "host_offline_or_disconnected");
    }
    if (this.inflightFor(record.host_id) >= MCP_INFLIGHT_MAX) {
      return rpcError(id, 429, -32029, "too_many_in_flight");
    }
    const reqId = crypto.randomUUID();
    const answer = new Promise<Response>((resolve) => {
      const timer = setTimeout(() => this.fail(reqId, 504, -32002, "host_timeout"), MCP_TIMEOUT_MS);
      this.pending.set(reqId, { host_id: record.host_id, id, timer, resolve });
    });
    const frame = {
      from: "relay",
      body: { type: "mcp_req", req_id: reqId, origin: record.origin, token_id: record.token_id, scopes: record.scopes, body },
    };
    try {
      host.send(JSON.stringify(frame));
    } catch {
      this.fail(reqId, 503, -32002, "host_offline_or_disconnected");
    }
    return answer;
  }

  /** The unexpired, unrevoked host token or OAuth access the bearer names, or null. */
  private async authorized(request: Request): Promise<CallerGrant | null> {
    const token = bearerToken(request);
    if (token === null || tokenUid(token) === null) {
      return null;
    }
    const hash = await sha256Hex(token);
    const now = Date.now();
    let match: McpTokenRecord | null = null;
    for (const record of this.tokens) {
      const usable = !record.revoked && (record.expires_at === null || record.expires_at * 1000 > now);
      if (constantTimeEqual(record.sha256_hash, hash) && usable) {
        match = record;
      }
    }
    const access: OauthAccess | null = match === null ? this.oauth.findAccess(hash, Math.floor(now / 1000)) : null;
    return match ?? access;
  }

  /** POST /internal/oauth: the Worker's OAuth operations on this room's state. */
  handleOauth(request: Request, sockets: RoomSocket[]): Promise<Response> {
    return handleOauthRequest(request, this.oauth, sockets);
  }

  /** DELETE /mcp: the named logical session is closed for good. */
  private closeSession(request: Request): Response {
    const session = request.headers.get("mcp-session-id");
    if (session === null || session === "") {
      return json({ error: "bad_request" }, 400);
    }
    if (this.closed.size >= MCP_CLOSED_MAX) {
      const oldest = this.closed.values().next();
      if (oldest.value !== undefined) {
        this.closed.delete(oldest.value);
      }
    }
    this.closed.add(session);
    return new Response(null, { status: 204, headers: applySecurityHeaders(new Headers()) });
  }

  /** Settle one pending call with a prebuilt response. Unknown ids are ignored. */
  private finish(reqId: string, response: Response): void {
    const call = this.pending.get(reqId);
    if (call === undefined) {
      return;
    }
    clearTimeout(call.timer);
    this.pending.delete(reqId);
    call.resolve(response);
  }

  /** Settle one pending call with a JSON-RPC error carrying its id. */
  private fail(reqId: string, status: number, code: number, message: string): void {
    const call = this.pending.get(reqId);
    if (call !== undefined) {
      this.finish(reqId, rpcError(call.id, status, code, message));
    }
  }

  /** Apply a host's sync: its set is replaced, other hosts' sets are kept. */
  private syncTokens(hostId: string, list: unknown): McpFrame {
    const records = parseSyncList(list, hostId);
    if (records === null) {
      return "rejected";
    }
    this.tokens = this.tokens.filter((record) => record.host_id !== hostId).concat(records);
    return "stored";
  }

  /**
   * End one of the sender's own host tokens, or one of its OAuth grants (the
   * grant id is the token_id). Another host's id or grant changes nothing.
   */
  private revokeToken(hostId: string, origin: "host" | "oauth" | null, tokenId: unknown): McpFrame {
    if (typeof tokenId !== "string" || origin === null) {
      return "rejected";
    }
    if (origin === "oauth") {
      return this.oauth.revokeGrant(hostId, tokenId) ? "stored" : "handled";
    }
    for (const record of this.tokens) {
      if (record.origin === "host" && record.host_id === hostId && record.token_id === tokenId) {
        record.revoked = true;
      }
    }
    return "stored";
  }

  /** The envelope a socket sent, or undefined when it is not a JSON object. */
  private parseEnvelope(message: string): Record<string, unknown> | undefined {
    try {
      return asRecord(JSON.parse(message)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** How many calls are in flight to one host. */
  private inflightFor(hostId: string): number {
    let count = 0;
    for (const call of this.pending.values()) {
      if (call.host_id === hostId) {
        count += 1;
      }
    }
    return count;
  }

  /** Spend one call from the token's window; false when it is exhausted. */
  private takeRate(tokenId: string, now: number): boolean {
    const fresh = (this.rates.get(tokenId) ?? []).filter((stamp) => now - stamp < MCP_RATE_WINDOW_MS);
    const allowed = fresh.length < MCP_RATE_MAX;
    if (allowed) {
      fresh.push(now);
    }
    this.rates.set(tokenId, fresh);
    return allowed;
  }
}
