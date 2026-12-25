// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { b64urlEncode, sha256Hex } from "../src/codec.js";
import { handleCallback, handleLogin, safeReturnPath, signSession } from "../src/auth.js";
import worker, { type Env } from "../src/index.js";
import { newConnId, UserRoom } from "../src/room.js";
import type { RoomAttachment } from "../src/protocol.js";
import type { RoomNamespace, RoomStub } from "../src/ws.js";
import { FakeAssets, FakeRoomState, fakeFetch, type FakeRoomSocket } from "./fakes.js";

const UID = 5150;
const HOST_ID = "0123456789abcdef";
const SECRET = "test-session-secret";
const ORIGIN = "https://remote.univerlab.org";
const REDIRECT = "http://127.0.0.1:53682/callback";
const MCP_URL = `${ORIGIN}/mcp`;
const RPC = { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} };
const FORM = "application/x-www-form-urlencoded";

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

/** The worker's env over one user's room, with the room awaited before the test runs. */
async function harness(): Promise<{ env: Env; room: UserRoom; state: FakeRoomState; host: FakeRoomSocket }> {
  const binding = new RoomsBinding();
  const { room, state } = binding.entry(String(UID));
  await room.ready;
  const host = state.makeSocket();
  state.acceptWebSocket(host);
  host.serializeAttachment({ role: "host", conn: newConnId(), host_id: HOST_ID, label: "laptop" } as RoomAttachment);
  const env = { USER_ROOM: binding, ASSETS: new FakeAssets(), SESSION_SECRET: SECRET } as unknown as Env;
  return { env, room, state, host };
}

/** The signed-in browser's cookie for the test user. */
async function sessionCookie(): Promise<string> {
  const value = await signSession(UID, "octo", SECRET, Math.floor(Date.now() / 1000));
  return `__Host-cr_session=${value}`;
}

/** A PKCE verifier and its S256 challenge. */
async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: b64urlEncode(digest) };
}

/** POST /oauth/register with a body; returns the client_id. */
async function register(env: Env, redirectUris: string[] = [REDIRECT]): Promise<string> {
  const response = await worker.fetch(
    new Request(`${ORIGIN}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Test client", redirect_uris: redirectUris }),
    }),
    env,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** The consent request for `clientId`, its challenge and the signed-in user's approval. */
async function authorize(env: Env, clientId: string, challenge: string, decision = "approve"): Promise<string> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    host_id: HOST_ID,
    scope: "read",
  });
  const page = await worker.fetch(
    new Request(`${ORIGIN}/oauth/authorize?${query}`, { headers: { cookie: await sessionCookie() } }),
    env,
  );
  expect(page.status).toBe(200);
  const sig = /name="sig" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  const form = new URLSearchParams(query);
  form.set("sig", sig);
  form.set("decision", decision);
  const answer = await worker.fetch(
    new Request(`${ORIGIN}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": FORM, cookie: await sessionCookie() },
      body: form.toString(),
    }),
    env,
  );
  expect(answer.status).toBe(302);
  return new URL(answer.headers.get("location") ?? "").searchParams.get("code") ?? "";
}

/** POST /oauth/token with the given form fields. */
async function tokenPost(env: Env, fields: Record<string, string>): Promise<Response> {
  return worker.fetch(
    new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "content-type": FORM },
      body: new URLSearchParams(fields).toString(),
    }),
    env,
  );
}

/** Exchange a code for tokens with the verifier; the response must be 200. */
async function exchange(env: Env, clientId: string, code: string, verifier: string): Promise<Record<string, string>> {
  const response = await tokenPost(env, {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, string>;
}

/** POST /mcp with a bearer token and the JSON-RPC body. */
function mcpPost(token: string): Request {
  return new Request(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(RPC),
  });
}

/** Answer the host's pending mcp_req so the relay's HTTP call settles. */
function replyFromHost(room: UserRoom, host: FakeRoomSocket): void {
  const frames = host.frames() as Array<{ body: { type: string; req_id?: string } }>;
  const req = frames.filter((frame) => frame.body.type === "mcp_req").at(-1);
  room.webSocketMessage(host, JSON.stringify({ to: "room", body: { type: "mcp_res", req_id: req?.body.req_id, status: 200, body: { ok: true } } }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("OAuth discovery metadata", () => {
  it("publishes RFC 8414 metadata with S256 and the four endpoints", async () => {
    const { env } = await harness();
    const response = await worker.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`), env);
    expect(response.status).toBe(200);
    const meta = (await response.json()) as Record<string, unknown>;
    expect(meta["issuer"]).toBe(ORIGIN);
    expect(meta["authorization_endpoint"]).toBe(`${ORIGIN}/oauth/authorize`);
    expect(meta["token_endpoint"]).toBe(`${ORIGIN}/oauth/token`);
    expect(meta["registration_endpoint"]).toBe(`${ORIGIN}/oauth/register`);
    expect(meta["revocation_endpoint"]).toBe(`${ORIGIN}/oauth/revoke`);
    expect(meta["code_challenge_methods_supported"]).toEqual(["S256"]);
    expect(meta["grant_types_supported"]).toEqual(["authorization_code", "refresh_token"]);
  });

  it("names the authorization server in the protected-resource metadata", async () => {
    const { env } = await harness();
    const response = await worker.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`), env);
    const meta = (await response.json()) as Record<string, unknown>;
    expect(meta["resource"]).toBe(MCP_URL);
    expect(meta["authorization_servers"]).toEqual([ORIGIN]);
  });
});

describe("POST /oauth/register", () => {
  it("accepts https and loopback http redirect URIs", async () => {
    const { env } = await harness();
    const clientId = await register(env, ["https://claude.ai/api/mcp/auth_callback", "http://localhost:8080/cb"]);
    expect(clientId.length).toBeGreaterThan(0);
  });

  it.each([
    ["plain http on a public host", "http://example.com/cb"],
    ["a javascript: URI", "javascript:alert(1)"],
    ["a URI with a fragment", "https://example.com/cb#frag"],
  ])("refuses %s with invalid_redirect_uri", async (_label, uri) => {
    const { env } = await harness();
    const response = await worker.fetch(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [uri] }),
      }),
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_redirect_uri" });
  });
});

describe("OAuth code + PKCE flow into POST /mcp", () => {
  it("exchanges a code with the verifier and calls the host through the access token", async () => {
    const { env, room, host } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const code = await authorize(env, clientId, challenge);
    const tokens = await exchange(env, clientId, code, verifier);
    expect(tokens["access_token"]).toMatch(/^cnpy_oa_5150_[0-9a-f]{64}$/);
    expect(tokens["refresh_token"]).toMatch(/^cnpy_rt_5150_[0-9a-f]{64}$/);

    const synced = (host.frames() as Array<{ body: { type: string; sha256_hash?: string } }>).find(
      (frame) => frame.body.type === "mcp_token_sync",
    );
    expect(synced?.body.sha256_hash).toBe(await sha256Hex(tokens["access_token"] ?? ""));

    const pending = worker.fetch(mcpPost(tokens["access_token"] ?? ""), env);
    await new Promise((resolve) => setTimeout(resolve, 5));
    replyFromHost(room, host);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("refuses a wrong verifier and burns the code", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const code = await authorize(env, clientId, challenge);
    const wrong = await tokenPost(env, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: `${verifier.slice(1)}x`,
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: "invalid_grant" });
    const retry = await tokenPost(env, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(retry.status).toBe(400);
  });

  it("refuses a replayed code", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const code = await authorize(env, clientId, challenge);
    await exchange(env, clientId, code, verifier);
    const replay = await tokenPost(env, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "invalid_grant" });
  });

  it("refuses a code that outlived its 120 s lifetime", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { env } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const code = await authorize(env, clientId, challenge);
    vi.setSystemTime(Date.now() + 121000);
    const late = await tokenPost(env, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(late.status).toBe(400);
  });

  it("does not issue a code when the user denies consent", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const code = await authorize(env, clientId, challenge, "deny");
    expect(code).toBe("");
  });
});

describe("refresh rotation and revocation", () => {
  it("rotates refresh tokens and revokes the family on reuse", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const first = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);

    const rotated = await tokenPost(env, {
      grant_type: "refresh_token",
      refresh_token: first["refresh_token"] ?? "",
      client_id: clientId,
    });
    expect(rotated.status).toBe(200);
    const second = (await rotated.json()) as Record<string, string>;
    expect(second["refresh_token"]).not.toBe(first["refresh_token"]);

    const reuse = await tokenPost(env, {
      grant_type: "refresh_token",
      refresh_token: first["refresh_token"] ?? "",
      client_id: clientId,
    });
    expect(reuse.status).toBe(400);

    const family = await tokenPost(env, {
      grant_type: "refresh_token",
      refresh_token: second["refresh_token"] ?? "",
      client_id: clientId,
    });
    expect(family.status).toBe(400);
    const dead = await worker.fetch(mcpPost(second["access_token"] ?? ""), env);
    expect(dead.status).toBe(401);
  });

  it("answers 401 with WWW-Authenticate after revocation", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const tokens = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);

    const revoke = await worker.fetch(
      new Request(`${ORIGIN}/oauth/revoke`, {
        method: "POST",
        headers: { "content-type": FORM },
        body: new URLSearchParams({ token: tokens["access_token"] ?? "" }).toString(),
      }),
      env,
    );
    expect(revoke.status).toBe(200);

    const response = await worker.fetch(mcpPost(tokens["access_token"] ?? ""), env);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`);
  });

  it("refuses a refresh token as a bearer at POST /mcp", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const tokens = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);
    const response = await worker.fetch(mcpPost(tokens["refresh_token"] ?? ""), env);
    expect(response.status).toBe(401);
  });
});

/** The token_ids a host was told about, by frame type. */
function tokenIdsOf(host: FakeRoomSocket, type: string): string[] {
  return (host.frames() as Array<{ body: { type: string; token_id?: string } }>)
    .filter((frame) => frame.body.type === type)
    .map((frame) => frame.body.token_id ?? "");
}

describe("sign-in returns to the authorize request", () => {
  const authorizePath = "/oauth/authorize?client_id=abc&state=xyz";

  it("sends a signed-out browser through login with its authorize URL", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      host_id: HOST_ID,
    });
    const response = await worker.fetch(new Request(`${ORIGIN}/oauth/authorize?${query}`), env);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(location.pathname).toBe("/auth/login");
    expect(safeReturnPath(location.searchParams.get("return"))).toBe(`/oauth/authorize?${query}`);
  });

  it("keeps the return path through GitHub and redirects back after the callback", async () => {
    const env = { GITHUB_CLIENT_ID: "cid", GITHUB_CLIENT_SECRET: "csecret", SESSION_SECRET: SECRET } as unknown as Env;
    const login = handleLogin(new Request(`${ORIGIN}/auth/login?return=${encodeURIComponent(authorizePath)}`), env);
    const cookie = /cr_return=([^;]+)/.exec(login.headers.get("set-cookie") ?? "")?.[1] ?? "";
    expect(decodeURIComponent(cookie)).toBe(authorizePath);

    const fake = fakeFetch([
      { url: "login/oauth/access_token", status: 200, body: { access_token: "gho_token" } },
      { url: "api.github.com/user", status: 200, body: { id: UID, login: "octo" } },
    ]);
    const callback = await handleCallback(
      new Request(`${ORIGIN}/auth/callback?code=abc&state=st1`, {
        headers: { cookie: `cr_oauth_state=st1; cr_return=${cookie}` },
      }),
      env,
      fake.fetchImpl,
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(authorizePath);
  });

  it("refuses any return path that is not the authorize endpoint", () => {
    expect(safeReturnPath("https://evil.example/oauth/authorize?x=1")).toBeNull();
    expect(safeReturnPath("//evil.example/oauth/authorize?x=1")).toBeNull();
    expect(safeReturnPath("/app")).toBeNull();
    expect(safeReturnPath(null)).toBeNull();
  });
});

describe("host sync on family revoke", () => {
  it("tells the host every access token a refresh reuse revoked", async () => {
    const { env, host } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const first = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);
    const rotated = await tokenPost(env, { grant_type: "refresh_token", refresh_token: first["refresh_token"] ?? "", client_id: clientId });
    expect(rotated.status).toBe(200);
    const reuse = await tokenPost(env, { grant_type: "refresh_token", refresh_token: first["refresh_token"] ?? "", client_id: clientId });
    expect(reuse.status).toBe(400);

    const synced = tokenIdsOf(host, "mcp_token_sync");
    const revoked = tokenIdsOf(host, "mcp_token_revoke");
    expect(synced.length).toBe(2);
    expect([...revoked].sort()).toEqual([...synced].sort());
  });
});
