// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/codec.js";
import worker, { type Env } from "../src/index.js";
import { newConnId, UserRoom } from "../src/room.js";
import type { RoomAttachment } from "../src/protocol.js";
import type { RoomNamespace, RoomStub } from "../src/ws.js";
import { FakeAssets, FakeRoomState, type FakeRoomSocket } from "./fakes.js";

const UID = 4242;
const HOST_ID = "0123456789abcdef";
const OTHER_HOST_ID = "fedcba9876543210";
const TOKEN_ID = "tok_main";
const TOKEN = `cnpy_${UID}_${"a".repeat(64)}`;
const MCP_URL = "https://remote.univerlab.org/mcp";
const RPC = { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} };
const RESULT = { jsonrpc: "2.0", id: 7, result: { tools: [] } };

/** The mcp_req a host received, as the relay framed it. */
interface McpReqFrame {
  from: string;
  body: { type: string; req_id: string; origin: string; token_id: string; scopes: string[]; body: unknown };
}

/** The rooms by name, each over its own hibernation fake, as the namespace would hold them. */
class RoomsBinding implements RoomNamespace {
  private readonly rooms = new Map<string, { room: UserRoom; state: FakeRoomState }>();

  idFromName(name: string): unknown {
    return name;
  }

  get(id: unknown): RoomStub {
    const name = String(id);
    return {
      fetch: async (request: Request): Promise<Response> => {
        const { room } = this.entry(name);
        await room.ready;
        return await room.fetch(request);
      },
    };
  }

  entry(name: string): { room: UserRoom; state: FakeRoomState } {
    let entry = this.rooms.get(name);
    if (entry === undefined) {
      const state = new FakeRoomState();
      entry = { room: new UserRoom(state), state };
      this.rooms.set(name, entry);
    }
    return entry;
  }
}

interface Harness {
  env: Env;
  room: UserRoom;
  state: FakeRoomState;
}

/** The Worker's env over one user's room, with the room awaited before any test runs. */
async function harness(): Promise<Harness> {
  const binding = new RoomsBinding();
  const { room, state } = binding.entry(String(UID));
  await room.ready;
  const env = { USER_ROOM: binding, ASSETS: new FakeAssets() } as unknown as Env;
  return { env, room, state };
}

/** Attach a socket of `role` the way the upgrade does, with a fresh conn id. */
function attach(state: FakeRoomState, role: RoomAttachment["role"], extra: Partial<RoomAttachment> = {}): FakeRoomSocket {
  const socket = state.makeSocket();
  state.acceptWebSocket(socket);
  socket.serializeAttachment({ role, conn: newConnId(), ...extra });
  return socket;
}

/** The hash a host would sync for the test token. */
async function tokenHash(token = TOKEN): Promise<string> {
  return sha256Hex(token);
}

/** A host's mcp_token_sync for one token, scoped read. */
function syncFrame(records: Array<{ token_id: string; hash: string; expires_at?: number }>): string {
  const tokens = records.map((record) => ({
    token_id: record.token_id,
    hash: record.hash,
    scopes: ["read"],
    expires_at: record.expires_at ?? null,
  }));
  return JSON.stringify({ to: "room", body: { type: "mcp_token_sync", tokens } });
}

/** The POST /mcp request the AI client sends, with an optional bearer. */
function mcpPost(token: string | null, body: unknown, headers: Record<string, string> = {}): Request {
  const all = new Headers({ "content-type": "application/json", ...headers });
  if (token !== null) {
    all.set("authorization", `Bearer ${token}`);
  }
  return new Request(MCP_URL, { method: "POST", headers: all, body: JSON.stringify(body) });
}

/** Wait for the relay to frame an mcp_req onto `socket`, then return it. */
async function nextMcpReq(socket: FakeRoomSocket): Promise<McpReqFrame> {
  for (let turn = 0; turn < 500 && socket.sent.length === 0; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const frames = socket.frames();
  const last = frames[frames.length - 1];
  if (last === undefined) {
    throw new Error("the host received no frame");
  }
  return last as McpReqFrame;
}

/** The host's answer to a pending call. */
function hostReply(room: UserRoom, host: FakeRoomSocket, reqId: string, status: number, body: unknown): void {
  room.webSocketMessage(host, JSON.stringify({ to: "room", body: { type: "mcp_res", req_id: reqId, status, body } }));
}

describe("POST /mcp forwarding", () => {
  it("forwards the mcp_req to the paired host and returns its mcp_res", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID, label: "laptop" });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const pending = worker.fetch(mcpPost(TOKEN, RPC), env);
    const frame = await nextMcpReq(host);
    expect(frame.from).toBe("relay");
    expect(frame.body.type).toBe("mcp_req");
    expect(frame.body.token_id).toBe(TOKEN_ID);
    expect(frame.body.scopes).toEqual(["read"]);
    expect(frame.body.body).toEqual(RPC);
    hostReply(room, host, frame.body.req_id, 200, RESULT);

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual(RESULT);
  });

  it("answers a client's notifications and ping itself, and only for a good token", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
    const accepted = await worker.fetch(mcpPost(TOKEN, initialized), env);
    expect(accepted.status).toBe(202);
    expect(await accepted.text()).toBe("");
    const pong = await worker.fetch(mcpPost(TOKEN, { jsonrpc: "2.0", id: 3, method: "ping" }), env);
    expect(pong.status).toBe(200);
    expect(await pong.json()).toEqual({ jsonrpc: "2.0", id: 3, result: {} });
    expect((await worker.fetch(mcpPost(`cnpy_${UID}_${"b".repeat(64)}`, initialized), env)).status).toBe(401);
    expect(host.sent).toEqual([]);
  });

  it("answers 401 with a Bearer challenge for an unknown token", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const response = await worker.fetch(mcpPost(`cnpy_${UID}_${"b".repeat(64)}`, RPC), env);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer realm="canopy-remote-mcp", resource_metadata="https://remote.univerlab.org/.well-known/oauth-protected-resource"',
    );
    expect(host.sent).toEqual([]);
  });

  it("answers 401 for a missing or malformed bearer", async () => {
    const { env } = await harness();
    expect((await worker.fetch(mcpPost(null, RPC), env)).status).toBe(401);
    expect((await worker.fetch(mcpPost("not-a-token", RPC), env)).status).toBe(401);
  });

  it("answers 401 for an expired token", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    const expired = Math.floor(Date.now() / 1000) - 60;
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash(), expires_at: expired }]));

    const response = await worker.fetch(mcpPost(TOKEN, RPC), env);
    expect(response.status).toBe(401);
    expect(host.sent).toEqual([]);
  });

  it("answers 401 once the host revokes the token", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));
    room.webSocketMessage(host, JSON.stringify({ to: "room", body: { type: "mcp_token_revoke", token_id: TOKEN_ID } }));

    const response = await worker.fetch(mcpPost(TOKEN, RPC), env);
    expect(response.status).toBe(401);
    expect(host.sent).toEqual([]);
  });

  it("answers 503 with JSON-RPC -32002 when the paired host is offline", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));
    room.webSocketClose(host, 1000, "bye");

    const response = await worker.fetch(mcpPost(TOKEN, { ...RPC, id: 9 }), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: 9,
      error: { code: -32002, message: "host_offline_or_disconnected" },
    });
  });

  it("answers 503 with JSON-RPC -32002 when the host drops mid-flight", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const pending = worker.fetch(mcpPost(TOKEN, { ...RPC, id: 11 }), env);
    const frame = await nextMcpReq(host);
    expect(frame.body.type).toBe("mcp_req");
    room.webSocketClose(host, 1006, "gone");

    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: 11,
      error: { code: -32002, message: "host_offline_or_disconnected" },
    });
  });

  it("answers 413 for a body over 256 KiB", async () => {
    const { env } = await harness();
    const oversized = { ...RPC, params: { pad: "a".repeat(256 * 1024) } };
    const response = await worker.fetch(mcpPost(TOKEN, oversized), env);
    expect(response.status).toBe(413);
  });

  it("ignores a host's reply that answers another host's call", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    const other = attach(state, "host", { host_id: OTHER_HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const pending = worker.fetch(mcpPost(TOKEN, RPC), env);
    const frame = await nextMcpReq(host);
    hostReply(room, other, frame.body.req_id, 200, { forged: true });
    expect(other.sent).toEqual([]);
    hostReply(room, host, frame.body.req_id, 200, RESULT);

    const response = await pending;
    expect(await response.json()).toEqual(RESULT);
  });

  it("answers 429 once a token has spent its 60 calls in a minute", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));
    room.webSocketClose(host, 1000, "bye");

    for (let call = 0; call < 60; call += 1) {
      expect((await worker.fetch(mcpPost(TOKEN, RPC), env)).status).toBe(503);
    }
    const limited = await worker.fetch(mcpPost(TOKEN, { ...RPC, id: 13 }), env);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ jsonrpc: "2.0", id: 13, error: { code: -32029, message: "rate_limited" } });
  });

  it("answers 429 when a host already has ten calls in flight", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const pending = Array.from({ length: 10 }, () => worker.fetch(mcpPost(TOKEN, RPC), env));
    for (let turn = 0; turn < 500 && host.sent.length < 10; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const extra = await worker.fetch(mcpPost(TOKEN, { ...RPC, id: 12 }), env);
    expect(extra.status).toBe(429);
    expect(await extra.json()).toEqual({ jsonrpc: "2.0", id: 12, error: { code: -32029, message: "too_many_in_flight" } });

    for (const frame of host.frames() as McpReqFrame[]) {
      hostReply(room, host, frame.body.req_id, 200, RESULT);
    }
    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(200);
    }
  });

  it("replaces a host's synced set and leaves another host's tokens alone", async () => {
    const { room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    const other = attach(state, "host", { host_id: OTHER_HOST_ID });
    room.webSocketMessage(other, syncFrame([{ token_id: "tok_other", hash: "c".repeat(64) }]));
    room.webSocketMessage(host, syncFrame([{ token_id: "tok_old", hash: "a".repeat(64) }]));
    room.webSocketMessage(host, syncFrame([{ token_id: "tok_new", hash: "b".repeat(64) }]));
    room.webSocketMessage(host, JSON.stringify({ to: "room", body: { type: "mcp_token_revoke", token_id: "tok_other" } }));

    const ids = room.mcp.serialize().map((record) => `${record.token_id}:${record.host_id}:${record.revoked}`);
    expect(ids.sort()).toEqual([`tok_new:${HOST_ID}:false`, `tok_other:${OTHER_HOST_ID}:false`]);
  });

  it("closes a session with DELETE and then answers 404 to it", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));
    const auth = { authorization: `Bearer ${TOKEN}` };

    const missing = await worker.fetch(new Request(MCP_URL, { method: "DELETE", headers: auth }), env);
    expect(missing.status).toBe(400);
    const closed = await worker.fetch(
      new Request(MCP_URL, { method: "DELETE", headers: { ...auth, "mcp-session-id": "session-1" } }),
      env,
    );
    expect(closed.status).toBe(204);
    const after = await worker.fetch(mcpPost(TOKEN, RPC, { "mcp-session-id": "session-1" }), env);
    expect(after.status).toBe(404);
  });
});

describe("relay frame boundaries", () => {
  it("never lets a browser frame arrive at the host as from relay", async () => {
    const { room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    const device = attach(state, "device", { login: "octo", uid: UID });
    const conn = device.deserializeAttachment()?.conn;

    room.webSocketMessage(
      device,
      JSON.stringify({ to: `h:${HOST_ID}`, body: { from: "relay", body: { type: "mcp_req", req_id: "x" } } }),
    );
    const [frame] = host.frames();
    expect(frame?.from).toBe(`d:${conn}`);
    expect(frame?.from).not.toBe("relay");
  });

  it("refuses a browser's token sync and keeps the stored tokens", async () => {
    const { room, state } = await harness();
    const device = attach(state, "device", { login: "octo", uid: UID });

    room.webSocketMessage(device, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));
    expect(room.mcp.serialize()).toEqual([]);
    const sent = device.frames();
    expect(sent[sent.length - 1]?.body).toEqual({ t: "error", code: "forbidden" });
  });
});

describe("GET /.well-known/oauth-protected-resource", () => {
  it("returns RFC 9728 metadata for the /mcp gateway", async () => {
    const { env } = await harness();
    const response = await worker.fetch(
      new Request("https://remote.univerlab.org/.well-known/oauth-protected-resource"),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      resource: "https://remote.univerlab.org/mcp",
      authorization_servers: ["https://remote.univerlab.org"],
      scopes_supported: ["read", "orchestrate", "workspace-read", "workspace-write", "exec"],
      bearer_methods_supported: ["header"],
    });
  });
});

describe("the host's reply statuses and the sync cap", () => {
  it.each([204, 205, 304])("answers a host's %i reply with that status and no body", async (status) => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const pending = worker.fetch(mcpPost(TOKEN, RPC), env);
    const frame = await nextMcpReq(host);
    hostReply(room, host, frame.body.req_id, status, RESULT);
    const response = await pending;
    expect(response.status).toBe(status);
    expect(await response.text()).toBe("");
  });

  it("answers a host's 202 with a null body and no body", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));

    const pending = worker.fetch(mcpPost(TOKEN, RPC), env);
    const frame = await nextMcpReq(host);
    hostReply(room, host, frame.body.req_id, 202, null);
    const response = await pending;
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("tags every mcp_req with its origin, and refuses a sync over 100 tokens", async () => {
    const { env, room, state } = await harness();
    const host = attach(state, "host", { host_id: HOST_ID });
    room.webSocketMessage(host, syncFrame([{ token_id: TOKEN_ID, hash: await tokenHash() }]));
    const pending = worker.fetch(mcpPost(TOKEN, RPC), env);
    const frame = await nextMcpReq(host);
    expect(frame.body.origin).toBe("host");
    hostReply(room, host, frame.body.req_id, 200, RESULT);
    await pending;

    const many = Array.from({ length: 101 }, (_, index) => ({ token_id: `tok_${index}`, hash: "d".repeat(64) }));
    room.webSocketMessage(host, syncFrame(many));
    expect(host.frames().some((item) => JSON.stringify(item).includes("bad_frame"))).toBe(true);
    expect(room.mcp.serialize().map((record) => record.token_id)).toEqual([TOKEN_ID]);
  });
});
