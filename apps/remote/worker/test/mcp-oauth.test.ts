// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { b64urlEncode } from "../src/codec.js";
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
  form.set("fixed_host", HOST_ID);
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

    const grants = latestGrants(host);
    expect(grants).toHaveLength(1);
    expect(grants[0]?.client_name).toBe("Test client");
    expect(JSON.stringify(host.frames())).not.toContain(tokens["access_token"] ?? "NO_TOKEN");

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

/** The grant metadata of one `mcp_grant_sync` frame. */
interface GrantSummary {
  grant_id: string;
  client_name: string;
  scopes: string[];
  expires_at: number;
}

/** Every `mcp_grant_sync` the host received, in order. */
function grantSyncs(host: FakeRoomSocket): GrantSummary[][] {
  return (host.frames() as Array<{ body: { type: string; grants?: GrantSummary[] } }>)
    .filter((frame) => frame.body.type === "mcp_grant_sync")
    .map((frame) => frame.body.grants ?? []);
}

/** A host joins the room over the upgrade; returns the `mcp_grant_sync` bodies it was sent, in order. */
async function joinedGrantSyncs(room: UserRoom, hostId: string): Promise<unknown[][]> {
  const response = await room.fetch(
    new Request("https://user-room/", {
      headers: new Headers({ upgrade: "websocket", "x-relay-role": "host", "x-relay-host-id": hostId, "x-relay-label": "laptop" }),
    }),
  );
  const client = (response as unknown as { webSocket?: JoinedClient }).webSocket;
  if (client === undefined) {
    throw new Error("expected a 101 carrying a client socket");
  }
  const messages: string[] = [];
  client.addEventListener("message", (event) => messages.push(String((event as { data: unknown }).data)));
  client.accept();
  await new Promise((resolve) => setTimeout(resolve, 1));
  return messages
    .map((message) => (JSON.parse(message) as { body: { type: string; grants?: unknown[] } }).body)
    .filter((body) => body.type === "mcp_grant_sync")
    .map((body) => body.grants ?? []);
}

/** The client end of an upgraded socket, as the test runtime hands it back. */
interface JoinedClient {
  accept(): void;
  addEventListener(type: "message", listener: (event: unknown) => void): void;
}

/** The grant list of the newest `mcp_grant_sync`, or [] when none arrived. */
function latestGrants(host: FakeRoomSocket): GrantSummary[] {
  return grantSyncs(host).at(-1) ?? [];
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

describe("host sync on grant end", () => {
  it("tells the host its grant list is empty after a refresh reuse ends the grant", async () => {
    const { env, host } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const first = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);
    const rotated = await tokenPost(env, { grant_type: "refresh_token", refresh_token: first["refresh_token"] ?? "", client_id: clientId });
    expect(rotated.status).toBe(200);
    expect(latestGrants(host)).toHaveLength(1);
    const reuse = await tokenPost(env, { grant_type: "refresh_token", refresh_token: first["refresh_token"] ?? "", client_id: clientId });
    expect(reuse.status).toBe(400);

    expect(grantSyncs(host).length).toBeGreaterThanOrEqual(3);
    expect(latestGrants(host)).toEqual([]);
    expect(tokenIdsOf(host, "mcp_token_sync")).toEqual([]);
    expect(tokenIdsOf(host, "mcp_token_revoke")).toEqual([]);
  });

  it("answers invalid_grant to a spent refresh token older than 24 h and ends nothing", async () => {
    const { env, host } = await harness();
    const clientId = await register(env);
    const { verifier, challenge } = await pkce();
    const first = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);
    const rotated = await tokenPost(env, { grant_type: "refresh_token", refresh_token: first["refresh_token"] ?? "", client_id: clientId });
    expect(rotated.status).toBe(200);
    const second = (await rotated.json()) as Record<string, string>;
    const syncsBefore = grantSyncs(host).length;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 86401000);
      const reuse = await tokenPost(env, { grant_type: "refresh_token", refresh_token: first["refresh_token"] ?? "", client_id: clientId });
      expect(reuse.status).toBe(400);
      expect(await reuse.json()).toEqual({ error: "invalid_grant" });
      expect(grantSyncs(host).length).toBe(syncsBefore);
      expect(latestGrants(host)).toHaveLength(1);
      const live = await tokenPost(env, { grant_type: "refresh_token", refresh_token: second["refresh_token"] ?? "", client_id: clientId });
      expect(live.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** The first access and refresh pair of a fresh grant, with the grant's id from the host's sync. */
async function grantWithHost(env: Env, host: FakeRoomSocket): Promise<{ clientId: string; tokens: Record<string, string>; grantId: string }> {
  const clientId = await register(env);
  const { verifier, challenge } = await pkce();
  const tokens = await exchange(env, clientId, await authorize(env, clientId, challenge), verifier);
  return { clientId, tokens, grantId: latestGrants(host)[0]?.grant_id ?? "" };
}

/** An `mcp_token_revoke` frame from a host socket, naming an id and its origin. */
function revokeFrame(room: UserRoom, host: FakeRoomSocket, tokenId: string, origin?: "host" | "oauth"): void {
  const body = origin === undefined ? { type: "mcp_token_revoke", token_id: tokenId } : { type: "mcp_token_revoke", origin, token_id: tokenId };
  room.webSocketMessage(host, JSON.stringify({ to: "room", body }));
}

describe("a grant the host can see and end", () => {
  it("answers invalid_grant to a refresh once the host revokes its grant, and 401 to its access", async () => {
    const { env, room, host } = await harness();
    const { clientId, tokens, grantId } = await grantWithHost(env, host);
    revokeFrame(room, host, grantId, "oauth");
    expect(latestGrants(host)).toEqual([]);

    const refreshed = await tokenPost(env, { grant_type: "refresh_token", refresh_token: tokens["refresh_token"] ?? "", client_id: clientId });
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toEqual({ error: "invalid_grant" });
    expect((await worker.fetch(mcpPost(tokens["access_token"] ?? ""), env)).status).toBe(401);
  });

  it("leaves another host's grant alone when a host revokes an id that is not its own", async () => {
    const { env, room, state, host } = await harness();
    const { clientId, tokens, grantId } = await grantWithHost(env, host);
    const other = state.makeSocket();
    state.acceptWebSocket(other);
    other.serializeAttachment({ role: "host", conn: newConnId(), host_id: "fedcba9876543210", label: "desk" } as RoomAttachment);
    revokeFrame(room, other, grantId, "oauth");

    const refreshed = await tokenPost(env, { grant_type: "refresh_token", refresh_token: tokens["refresh_token"] ?? "", client_id: clientId });
    expect(refreshed.status).toBe(200);
  });

  it("sends a joining host its live grants, and an empty list to a host with none", async () => {
    const { env, room, host } = await harness();
    await grantWithHost(env, host);
    expect(await joinedGrantSyncs(room, HOST_ID)).toEqual([[expect.objectContaining({ grant_id: expect.any(String) })]]);
    expect(await joinedGrantSyncs(room, "fedcba9876543210")).toEqual([[]]);
  });

  it("writes nothing for an unknown token at /oauth/revoke or /oauth/token", async () => {
    const { env, state } = await harness();
    const clientId = await register(env);
    const put = vi.spyOn(state.storage, "put");
    const unknown = `cnpy_oa_${UID}_${"a".repeat(64)}`;
    const revoked = await worker.fetch(new Request(`${ORIGIN}/oauth/revoke`, { method: "POST", headers: { "content-type": FORM }, body: new URLSearchParams({ token: unknown }).toString() }), env);
    expect(revoked.status).toBe(200);
    const refreshed = await tokenPost(env, { grant_type: "refresh_token", refresh_token: `cnpy_rt_${UID}_${"b".repeat(64)}`, client_id: clientId });
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toEqual({ error: "invalid_grant" });
    expect(put).not.toHaveBeenCalled();
  });

  it("spends each grant's 60 calls a minute, and a renewed access token does not start a new allowance", async () => {
    const { env, room, host } = await harness();
    const { clientId, tokens } = await grantWithHost(env, host);
    let access = tokens["access_token"] ?? "";
    for (let call = 0; call < 60; call += 1) {
      const pending = worker.fetch(mcpPost(access), env);
      await new Promise((resolve) => setTimeout(resolve, 1));
      replyFromHost(room, host);
      expect((await pending).status).toBe(200);
      if (call === 29) {
        const renewed = await tokenPost(env, { grant_type: "refresh_token", refresh_token: tokens["refresh_token"] ?? "", client_id: clientId });
        access = ((await renewed.json()) as Record<string, string>)["access_token"] ?? "";
      }
    }
    const limited = await worker.fetch(mcpPost(access), env);
    expect(limited.status).toBe(429);
  });

  it("refuses an oversized /oauth/* body with 413 before reading state, and a redirect URI over 512 characters", async () => {
    const { env, state } = await harness();
    const put = vi.spyOn(state.storage, "put");
    const big = await tokenPost(env, { grant_type: "refresh_token", refresh_token: "x".repeat(17000), client_id: "x" });
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "invalid_request" });

    // 513 characters in all: one past the 512 limit.
    const longUri = `https://a.example/${"a".repeat(513 - "https://a.example/".length)}`;
    expect(longUri.length).toBe(513);
    const query = new URLSearchParams({ response_type: "code", client_id: "c", redirect_uri: longUri, code_challenge: "x", code_challenge_method: "S256", host_id: HOST_ID });
    const page = await worker.fetch(new Request(`${ORIGIN}/oauth/authorize?${query}`, { headers: { cookie: await sessionCookie() } }), env);
    expect(page.status).toBe(400);
    expect(await page.json()).toEqual({ error: "invalid_redirect_uri" });
    expect(put).not.toHaveBeenCalled();

    // 512 characters is the limit itself: it passes the length check and fails only on the unknown client.
    const limitUri = `https://a.example/${"a".repeat(512 - "https://a.example/".length)}`;
    query.set("redirect_uri", limitUri);
    const atLimit = await worker.fetch(new Request(`${ORIGIN}/oauth/authorize?${query}`, { headers: { cookie: await sessionCookie() } }), env);
    expect(await atLimit.json()).toEqual({ error: "invalid_client" });
  });

  it("drops control and direction-changing characters from a client's name", async () => {
    const { env } = await harness();
    const response = await worker.fetch(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Cla\u001b[2Jude\u202e\n", redirect_uris: [REDIRECT] }),
      }),
      env,
    );
    expect(((await response.json()) as { client_name: string }).client_name).toBe("Cla[2Jude");
  });

  it("refuses a registration with a redirect URI over 512 characters as invalid_redirect_uri, before any state is read", async () => {
    const { env, state } = await harness();
    const put = vi.spyOn(state.storage, "put");
    const longUri = `https://a.example/${"a".repeat(513 - "https://a.example/".length)}`;
    const refused = await worker.fetch(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Claude", redirect_uris: [longUri] }),
      }),
      env,
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "invalid_redirect_uri" });
    expect(put).not.toHaveBeenCalled();

    const limitUri = `https://a.example/${"a".repeat(512 - "https://a.example/".length)}`;
    const accepted = await worker.fetch(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Claude", redirect_uris: [limitUri] }),
      }),
      env,
    );
    expect(accepted.status).toBe(201);
  });
});

/** The sorted keys of one JSON object. */
function keysOf(value: unknown): string[] {
  return Object.keys(value as Record<string, unknown>).sort();
}

describe("the wire frames, as literal examples", () => {
  it("emits the grant and request frames in the documented shape", async () => {
    const { env, room, host } = await harness();
    const { tokens, grantId } = await grantWithHost(env, host);
    const pending = worker.fetch(mcpPost(tokens["access_token"] ?? ""), env);
    await new Promise((resolve) => setTimeout(resolve, 1));
    replyFromHost(room, host);
    await pending;

    const sent = (host.frames() as Array<{ body: Record<string, unknown> }>).map((frame) => frame.body);
    const sync: Record<string, unknown> = sent.filter((body) => body["type"] === "mcp_grant_sync").at(-1) ?? {};
    const req: Record<string, unknown> = sent.filter((body) => body["type"] === "mcp_req").at(-1) ?? {};
    const documentedSync = JSON.parse(
      '{"type":"mcp_grant_sync","grants":[{"grant_id":"4d2c0c1e-3b7a-4f1e-9a55-0d7e2b1c9f10","client_name":"Claude","scopes":["read"],"expires_at":2592000}]}',
    ) as Record<string, unknown>;
    const documentedReq = JSON.parse(
      '{"type":"mcp_req","req_id":"r1","origin":"oauth","token_id":"4d2c0c1e-3b7a-4f1e-9a55-0d7e2b1c9f10","scopes":["read"],"body":{"jsonrpc":"2.0","id":1,"method":"tools/list"}}',
    ) as Record<string, unknown>;
    expect(keysOf(sync)).toEqual(keysOf(documentedSync));
    expect(keysOf((sync["grants"] as unknown[])[0])).toEqual(keysOf((documentedSync["grants"] as unknown[])[0]));
    expect(keysOf(req)).toEqual(keysOf(documentedReq));
    expect(req["origin"]).toBe("oauth");
    expect(req["token_id"]).toBe(grantId);
  });

  it("ends a grant from the documented mcp_token_revoke example", async () => {
    const { env, room, host } = await harness();
    const { tokens, grantId } = await grantWithHost(env, host);
    const revoke = JSON.parse(`{"to":"room","body":{"type":"mcp_token_revoke","origin":"oauth","token_id":"${grantId}"}}`) as unknown;
    room.webSocketMessage(host, JSON.stringify(revoke));
    expect(latestGrants(host)).toEqual([]);
    expect((await worker.fetch(mcpPost(tokens["access_token"] ?? ""), env)).status).toBe(401);
  });
});

/** A second computer's id, attached to the user's room alongside HOST_ID. */
const OTHER_HOST = "fedcba9876543210";

/** A room for the user with no computer attached, and the worker's env over it. */
async function emptyRoom(): Promise<{ env: Env; state: FakeRoomState }> {
  const binding = new RoomsBinding();
  const { room, state } = binding.entry(String(UID));
  await room.ready;
  return { env: { USER_ROOM: binding, ASSETS: new FakeAssets(), SESSION_SECRET: SECRET } as unknown as Env, state };
}

/** Attach one more host socket to the user's room. */
function attachHost(state: FakeRoomState, hostId: string, label: string): FakeRoomSocket {
  const socket = state.makeSocket();
  state.acceptWebSocket(socket);
  socket.serializeAttachment({ role: "host", conn: newConnId(), host_id: hostId, label } as RoomAttachment);
  return socket;
}

/** The authorize request's query, optionally naming a computer with host_id. */
function requestQuery(clientId: string, challenge: string, extra: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    scope: "read",
    ...extra,
  });
}

/** GET the consent page for a query, signed in. */
async function consentPageFor(env: Env, query: URLSearchParams): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}/oauth/authorize?${query}`, { headers: { cookie: await sessionCookie() } }), env);
}

/** The `sig` the consent page carries. */
async function sigOf(page: Response): Promise<string> {
  return /name="sig" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
}

/** POST a decision: the request's query as the form, plus the given fields. */
async function postDecision(env: Env, query: URLSearchParams, fields: Record<string, string>): Promise<Response> {
  const form = new URLSearchParams(query);
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  return worker.fetch(
    new Request(`${ORIGIN}/oauth/authorize`, { method: "POST", headers: { "content-type": FORM, cookie: await sessionCookie() }, body: form.toString() }),
    env,
  );
}

/** A client registered under `name`, so its name can carry markup. */
async function registerNamed(env: Env, name: string): Promise<string> {
  const response = await worker.fetch(
    new Request(`${ORIGIN}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT] }),
    }),
    env,
  );
  return ((await response.json()) as { client_id: string }).client_id;
}

describe("the consent page chooses the computer", () => {
  it("offers no choice and only a link to repeat the request when no computer is connected", async () => {
    const { env } = await emptyRoom();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const page = await consentPageFor(env, requestQuery(clientId, challenge));
    const text = await page.text();
    expect(page.status).toBe(200);
    expect(text).toContain("No computer is connected.");
    expect(text).toContain("turn the Remote on");
    expect(text).not.toContain('type="radio"');
    expect(text).not.toContain("<form");
    const href = (/class="button" href="([^"]+)"/.exec(text)?.[1] ?? "").replaceAll("&amp;", "&");
    expect(new URL(href, ORIGIN).searchParams.get("client_id")).toBe(clientId);
  });

  it("lists the one connected computer as a radio button, selected", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const text = await (await consentPageFor(env, requestQuery(clientId, challenge))).text();
    expect(text).toMatch(new RegExp(`type="radio" name="host_id" required value="${HOST_ID}" checked`));
    expect((text.match(/type="radio"/g) ?? []).length).toBe(1);
  });

  it("lists two connected computers by label, none selected", async () => {
    const { env, state } = await harness();
    attachHost(state, OTHER_HOST, "desk");
    const clientId = await register(env);
    const { challenge } = await pkce();
    const text = await (await consentPageFor(env, requestQuery(clientId, challenge))).text();
    expect((text.match(/type="radio" name="host_id"/g) ?? []).length).toBe(2);
    expect(text).not.toContain(" checked");
    expect(text).toContain("laptop");
    expect(text).toContain("desk");
  });

  it("shows a fixed computer's label with no radio button", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const page = await consentPageFor(env, requestQuery(clientId, challenge, { host_id: HOST_ID }));
    const text = await page.text();
    expect(page.status).toBe(200);
    expect(text).toContain("<strong>laptop</strong>");
    expect(text).not.toContain('type="radio"');
    expect(text).toContain(`name="host_id" value="${HOST_ID}"`);
  });

  it("refuses a fixed computer the user does not have as unknown_host", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const page = await consentPageFor(env, requestQuery(clientId, challenge, { host_id: OTHER_HOST }));
    expect(page.status).toBe(400);
    expect(await page.json()).toEqual({ error: "unknown_host" });
  });

  it("answers approval without a chosen computer with the page again, and issues no code", async () => {
    const { env, state } = await harness();
    attachHost(state, OTHER_HOST, "desk");
    const clientId = await register(env);
    const { challenge } = await pkce();
    const query = requestQuery(clientId, challenge);
    const sig = await sigOf(await consentPageFor(env, query));
    const answer = await postDecision(env, query, { sig, decision: "approve" });
    const text = await answer.text();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("location")).toBeNull();
    expect(text).toContain("Choose a computer before you allow access.");
    expect(text).not.toContain("code=");
  });

  it("refuses a chosen computer the user does not have as unknown_host", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const query = requestQuery(clientId, challenge);
    const sig = await sigOf(await consentPageFor(env, query));
    const answer = await postDecision(env, query, { sig, decision: "approve", host_id: OTHER_HOST });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "unknown_host" });
  });

  it("issues a code for the computer the user chose", async () => {
    const { env, state } = await harness();
    attachHost(state, OTHER_HOST, "desk");
    const clientId = await register(env);
    const { challenge } = await pkce();
    const query = requestQuery(clientId, challenge);
    const sig = await sigOf(await consentPageFor(env, query));
    const answer = await postDecision(env, query, { sig, decision: "approve", host_id: OTHER_HOST });
    expect(answer.status).toBe(302);
    expect(new URL(answer.headers.get("location") ?? "").searchParams.get("code")).toBeTruthy();
  });

  it("refuses a form that chooses another computer than the one the request fixed", async () => {
    const { env, state } = await harness();
    attachHost(state, OTHER_HOST, "desk");
    const clientId = await register(env);
    const { challenge } = await pkce();
    const query = requestQuery(clientId, challenge, { host_id: HOST_ID });
    const sig = await sigOf(await consentPageFor(env, query));
    const answer = await postDecision(env, query, { sig, decision: "approve", fixed_host: HOST_ID, host_id: OTHER_HOST });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "invalid_consent" });
  });

  it("refuses a form whose fixed computer was changed after signing", async () => {
    const { env, state } = await harness();
    attachHost(state, OTHER_HOST, "desk");
    const clientId = await register(env);
    const { challenge } = await pkce();
    const query = requestQuery(clientId, challenge, { host_id: HOST_ID });
    const sig = await sigOf(await consentPageFor(env, query));
    const answer = await postDecision(env, query, { sig, decision: "approve", fixed_host: "", host_id: OTHER_HOST });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "invalid_consent" });
  });

  it("escapes a client name that carries markup, and runs no script", async () => {
    const { env } = await harness();
    const clientId = await registerNamed(env, `<img src=x onerror="alert(1)"><script>x()</script>`);
    const { challenge } = await pkce();
    const text = await (await consentPageFor(env, requestQuery(clientId, challenge))).text();
    expect(text).not.toContain("<img");
    expect(text).not.toContain("<script");
    expect(text).toContain("&lt;img");
    expect(text).toContain("calls itself");
  });

  it("shows the redirect URI's host as the address that receives the access, and each scope's sentence", async () => {
    const { env } = await harness();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const text = await (await consentPageFor(env, requestQuery(clientId, challenge, { scope: "read orchestrate" }))).text();
    expect(text).toContain("Access goes to <strong>127.0.0.1:53682</strong>");
    expect(text).toContain("See sessions, graphs and their results.");
    expect(text).toContain("This is the same as access to the computer.");
    expect(text).toContain("canopy remote mcp oauth");
  });
});
