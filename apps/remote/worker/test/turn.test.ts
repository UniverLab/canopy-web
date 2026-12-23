// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth.js";
import { b64urlEncode } from "../src/codec.js";
import { __clearHostCache } from "../src/github.js";
import { TURN_GRANT_PATH, TURN_PROBE_PATH } from "../src/room.js";
import { INTERNAL_NOTIFY_PATH } from "../src/room-notify.js";
import { handleTurn, type TurnEnv } from "../src/turn.js";
import {
  BrokenTurnDailyNamespace,
  FakeTurnDailyNamespace,
  FakeTurnNamespace,
  fakeFetch,
  FakeHostRateLimitNamespace,
  type FakeFetch,
} from "./fakes.js";
import type { TurnDailyNamespace } from "../src/turn-daily.js";

const ORIGIN = "https://remote.univerlab.org";
const SECRET = "test-session-secret-that-is-long-enough";
const TEST_IP = "203.0.113.7";
const OTHER_IP = "198.51.100.9";

function turnEnv(
  rooms: FakeTurnNamespace,
  limit = new FakeHostRateLimitNamespace(),
  daily: TurnDailyNamespace = new FakeTurnDailyNamespace(),
  extra: Partial<TurnEnv> = {},
): TurnEnv {
  return {
    SESSION_SECRET: SECRET,
    TURN_KEY_ID: "turn-key-id",
    TURN_KEY_API_TOKEN: "turn-api-token",
    USER_ROOM: rooms,
    TURN_DAILY: daily,
    GITHUB_CLIENT_ID: "test-client-id",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    HOST_RATE_LIMIT: limit,
    ...extra,
  };
}

const UPSTREAM = { iceServers: [{ urls: "turn:turn.example:3478", username: "user", credential: "pass" }] };

function request(
  cookie?: string,
  token?: string,
  origin: string | null = ORIGIN,
  extra: Record<string, string> = {},
  path = "/turn",
): Request {
  const headers = new Headers();
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  if (token !== undefined) {
    headers.set("authorization", `Bearer ${token}`);
  }
  if (origin !== null) {
    headers.set("origin", origin);
  }
  for (const [name, value] of Object.entries(extra)) {
    headers.set(name, value);
  }
  return new Request(new URL(path, ORIGIN), { headers });
}

/** Wrap a fake fetch to also record the headers of every call. */
function recording(fake: FakeFetch): { fetchImpl: typeof fetch; seen: Array<Record<string, string>> } {
  const seen: Array<Record<string, string>> = [];
  const fetchImpl = (async (input: URL | Request | string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const record: Record<string, string> = {};
    headers.forEach((value, key) => {
      record[key] = value;
    });
    seen.push(record);
    return fake.fetchImpl(input, init);
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}

async function sessionCookie(uid: number, login: string): Promise<string> {
  const session = await signSession(uid, login, SECRET, Math.floor(Date.now() / 1000));
  return `__Host-cr_session=${session}`;
}

/** A pre-jti session: {uid, login, exp} signed the same way signSession signs. */
async function signLegacy(uid: number, login: string, secret: string, nowSec: number): Promise<string> {
  const payload = b64urlEncode(
    new TextEncoder().encode(JSON.stringify({ uid, login, exp: nowSec + 43200 })),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${b64urlEncode(new Uint8Array(signature))}`;
}

function githubStubs(user: { id: number; login: string }) {
  return fakeFetch([
    { url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM },
    { url: "api.github.com/user", status: 200, body: user },
    { url: "applications/", status: 200, body: { user } },
  ]);
}

beforeEach(() => {
  __clearHostCache();
});

describe("GET /turn", () => {
  it("serves a paired device when its room holds a connected host", async () => {
    const rooms = new FakeTurnNamespace(true, {
      "123": { devices: [{ uid: 123, login: "octo" }], hasHost: true },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 201, body: UPSTREAM }]);
    const { fetchImpl, seen } = recording(fake);
    const response = await handleTurn(request(await sessionCookie(123, "octo")), turnEnv(rooms), fetchImpl);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      iceServers: [...UPSTREAM.iceServers, { urls: "stun:stun.cloudflare.com:3478" }],
      ttl: 14400,
    });
    expect(fake.calls).toEqual([
      "https://rtc.live.cloudflare.com/v1/turn/keys/turn-key-id/credentials/generate-ice-servers",
    ]);
    expect(JSON.parse(fake.bodies[0] as string)).toEqual({ ttl: 14400 });
    expect(seen[0]?.["authorization"]).toBe("Bearer turn-api-token");
    expect(rooms.names).toEqual(["123", "123"]);
    expect(rooms.probed).toEqual([TURN_PROBE_PATH, TURN_GRANT_PATH, TURN_GRANT_PATH]);
  });

  it("denies a session with a device socket but no connected host", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "123": { devices: [{ uid: 123, login: "octo" }], hasHost: false },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(request(await sessionCookie(123, "octo")), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "not_in_room" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual(["123"]);
  });

  it("serves an allowlisted guest via ?owner= when the host is online and records the grant on the owner stub", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { guestAllow: [222], hasHost: true },
      "222": {},
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(222, "guest"), undefined, ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      iceServers: [...UPSTREAM.iceServers, { urls: "stun:stun.cloudflare.com:3478" }],
      ttl: 14400,
    });
    expect(fake.calls).toHaveLength(1);
    expect(rooms.names).toEqual(["100", "222"]);
    expect(rooms.grantCalls).toEqual([
      { room: "100", method: "GET", uid: 222 },
      { room: "100", method: "POST", uid: 222 },
    ]);
  });

  it("quotas an admitted guest on the owner stub by guest uid without affecting the owner", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { devices: [{ uid: 100, login: "owner" }], guestAllow: [222], hasHost: true },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const env = turnEnv(rooms);
    const guestCookie = await sessionCookie(222, "guest");
    const ownerCookie = await sessionCookie(100, "owner");
    for (let index = 0; index < 20; index += 1) {
      const response = await handleTurn(
        request(guestCookie, undefined, ORIGIN, {}, "/turn?owner=100"),
        env,
        fake.fetchImpl,
      );
      expect(response.status).toBe(200);
    }
    const limited = await handleTurn(
      request(guestCookie, undefined, ORIGIN, {}, "/turn?owner=100"),
      env,
      fake.fetchImpl,
    );
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    const owner = await handleTurn(request(ownerCookie), env, fake.fetchImpl);
    expect(owner.status).toBe(200);
  });

  it("denies an admitted guest via ?owner= when the host is offline", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { guestAllow: [222], hasHost: false },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(222, "guest"), undefined, ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "not_in_room" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual(["100"]);
  });

  it("serves a guest holding a live invite via ?owner= when the host is online", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { invites: [{ uid: 333, expires: Math.floor(Date.now() / 1000) + 3600 }], hasHost: true },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(333, "invited"), undefined, ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(fake.calls).toHaveLength(1);
    expect(rooms.names).toEqual(["100", "333"]);
  });

  it("denies a stranger naming another room with an online host", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { devices: [{ uid: 100, login: "owner" }], guestAllow: [222], hasHost: true },
      "999": { devices: [{ uid: 999, login: "stranger" }], hasHost: true },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(999, "stranger"), undefined, ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "not_in_room" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual(["100"]);
  });

  it("denies a session stranger with 403 not_in_room", async () => {
    const rooms = new FakeTurnNamespace(false, { "999": {} });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(request(await sessionCookie(999, "stranger")), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "not_in_room" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual(["999"]);
  });

  it("denies a guest whose invite expired with 403 not_in_room", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { invites: [{ uid: 333, expires: Math.floor(Date.now() / 1000) - 10 }], hasHost: true },
      "333": { invites: [{ uid: 333, expires: Math.floor(Date.now() / 1000) - 10 }], hasHost: true },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const viaOwner = await handleTurn(
      request(await sessionCookie(333, "expired"), undefined, ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(viaOwner.status).toBe(403);
    expect(await viaOwner.json()).toEqual({ error: "not_in_room" });
    const own = await handleTurn(request(await sessionCookie(333, "expired")), turnEnv(rooms), fake.fetchImpl);
    expect(own.status).toBe(403);
    expect(await own.json()).toEqual({ error: "not_in_room" });
    expect(fake.calls).toEqual([]);
  });

  it("ignores a malformed ?owner= parameter and checks the caller's own room", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { guestAllow: [222], hasHost: true },
      "222": { devices: [{ uid: 222, login: "user" }], hasHost: false },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    for (const bad of ["0", "-100", "abc", "100abc"]) {
      const response = await handleTurn(
        request(await sessionCookie(222, "user"), undefined, ORIGIN, {}, `/turn?owner=${bad}`),
        turnEnv(rooms),
        fake.fetchImpl,
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "not_in_room" });
    }
    expect(rooms.names).toEqual(["222", "222", "222", "222"]);
    expect(fake.calls).toEqual([]);
  });

  it("serves a host bearer while its room holds a paired device and a connected host", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "456": { devices: [{ uid: 456, login: "host-user" }], hasHost: true },
    });
    const fake = githubStubs({ id: 456, login: "host-user" });
    const env = turnEnv(rooms);
    const first = await handleTurn(request(undefined, "gho_valid"), env, fake.fetchImpl);
    expect(first.status).toBe(200);
    const second = await handleTurn(request(undefined, "gho_valid"), env, fake.fetchImpl);
    expect(second.status).toBe(200);
    expect(fake.calls.filter((url) => url.includes("api.github.com/user"))).toHaveLength(1);
    expect(rooms.names).toEqual(["456", "456", "456", "456"]);
  });

  it("denies a host bearer when its room has a paired device but no connected host", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "456": { devices: [{ uid: 456, login: "host-user" }], hasHost: false },
    });
    const fake = githubStubs({ id: 456, login: "host-user" });
    const response = await handleTurn(request(undefined, "gho_valid"), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "no_paired_device" });
    expect(fake.calls.filter((url) => url.includes("credentials/generate-ice-servers"))).toEqual([]);
  });

  it("ignores ?owner= on the host bearer path and always probes its own room", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { devices: [{ uid: 100, login: "other" }], hasHost: true },
      "456": { hasHost: false },
    });
    const fake = githubStubs({ id: 456, login: "host-user" });
    const response = await handleTurn(
      request(undefined, "gho_valid", ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "no_paired_device" });
    expect(rooms.names).toEqual(["456"]);
  });

  it("denies a host bearer with 403 no_paired_device when its room has no device", async () => {
    const rooms = new FakeTurnNamespace(false, { "456": { guestAllow: [789], hasHost: true } });
    const fake = githubStubs({ id: 456, login: "host-user" });
    const response = await handleTurn(request(undefined, "gho_valid"), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "no_paired_device" });
    expect(fake.calls.filter((url) => url.includes("credentials/generate-ice-servers"))).toEqual([]);
  });

  it("fails closed when the room probe throws, 500s or malforms", async () => {
    for (const behavior of ["throw", "bad-status", "malformed"] as const) {
      const sessionRooms = new FakeTurnNamespace(behavior);
      const sessionFake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const sessionResponse = await handleTurn(
        request(await sessionCookie(123, "octo")),
        turnEnv(sessionRooms),
        sessionFake.fetchImpl,
      );
      expect(sessionResponse.status).toBe(403);
      expect(await sessionResponse.json()).toEqual({ error: "not_in_room" });
      expect(sessionFake.calls).toEqual([]);

      const bearerRooms = new FakeTurnNamespace(behavior);
      const bearerFake = githubStubs({ id: 456, login: "host-user" });
      const bearerResponse = await handleTurn(request(undefined, "gho_valid"), turnEnv(bearerRooms), bearerFake.fetchImpl);
      expect(bearerResponse.status).toBe(403);
      expect(await bearerResponse.json()).toEqual({ error: "no_paired_device" });
      expect(bearerFake.calls.filter((url) => url.includes("credentials/generate-ice-servers"))).toEqual([]);
    }
  });

  it("accepts the legacy cr_session name on plaintext http", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const session = await signSession(123, "stranger", SECRET, Math.floor(Date.now() / 1000));
    const headers = new Headers({ cookie: `cr_session=${session}`, origin: ORIGIN });
    const req = new Request(new URL("/turn", "http://127.0.0.1/"), { headers });
    const response = await handleTurn(req, turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(200);
    expect(rooms.names).toEqual(["123", "123"]);
  });

  it("refuses the 21st grant within the hour with 429", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const env = turnEnv(rooms);
    const cookie = await sessionCookie(123, "octo");
    for (let index = 0; index < 20; index += 1) {
      const response = await handleTurn(request(cookie), env, fake.fetchImpl);
      expect(response.status).toBe(200);
    }
    const limited = await handleTurn(request(cookie), env, fake.fetchImpl);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    expect(fake.calls).toHaveLength(20);
    expect(rooms.names).toHaveLength(41);
    expect(rooms.probed.filter((path) => path === TURN_PROBE_PATH)).toHaveLength(21);
    expect(rooms.probed.filter((path) => path === TURN_GRANT_PATH)).toHaveLength(20 * 2 + 1);
  });

  it("counts only successful grants against the quota", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const cookie = await sessionCookie(123, "octo");
    const failing = fakeFetch([{ url: "credentials/generate-ice-servers", status: 500, body: {} }]);
    expect(await (await handleTurn(request(cookie), env, failing.fetchImpl)).json()).toEqual({
      error: "turn_unavailable",
    });
    const succeeding = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    for (let index = 0; index < 20; index += 1) {
      const response = await handleTurn(request(cookie), env, succeeding.fetchImpl);
      expect(response.status).toBe(200);
    }
    const limited = await handleTurn(request(cookie), env, succeeding.fetchImpl);
    expect(limited.status).toBe(429);
  });

  it("quotas one uid without touching another", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const env = turnEnv(rooms);
    const first = await sessionCookie(111, "first");
    const second = await sessionCookie(222, "second");
    for (let index = 0; index < 20; index += 1) {
      expect((await handleTurn(request(first), env, fake.fetchImpl)).status).toBe(200);
    }
    expect((await handleTurn(request(first), env, fake.fetchImpl)).status).toBe(429);
    expect((await handleTurn(request(second), env, fake.fetchImpl)).status).toBe(200);
  });

  it("keeps the counter across a fresh worker isolate over the same rooms", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const cookie = await sessionCookie(123, "octo");
    const upstream = () =>
      fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]).fetchImpl;
    for (let index = 0; index < 20; index += 1) {
      const response = await handleTurn(request(cookie), env, upstream());
      expect(response.status).toBe(200);
    }
    vi.resetModules();
    const fresh = await import("../src/turn.js");
    const limited = await fresh.handleTurn(request(cookie), env, upstream());
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });

  it("answers 502 when the upstream fails, without forwarding its body", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([
      { url: "credentials/generate-ice-servers", status: 500, body: { internal: "details" } },
    ]);
    const response = await handleTurn(request(await sessionCookie(123, "octo")), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "turn_unavailable" });
  });

  it("answers 401 with neither credential", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(request(), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual([]);
  });

  it("answers 401 for a signed session without a jti", async () => {
    const rooms = new FakeTurnNamespace(true, {
      "123": { devices: [{ uid: 123, login: "octo" }], hasHost: true },
    });
    const fake = fakeFetch([]);
    const legacy = await signLegacy(123, "octo", SECRET, Math.floor(Date.now() / 1000));
    const response = await handleTurn(request(`__Host-cr_session=${legacy}`), turnEnv(rooms), fake.fetchImpl);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fake.calls).toEqual([]);
  });

  it("turn_accepts_same_origin_get_without_origin", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(123, "octo"), undefined, null, { "sec-fetch-site": "same-origin" }),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      iceServers: [...UPSTREAM.iceServers, { urls: "stun:stun.cloudflare.com:3478" }],
      ttl: 14400,
    });
    expect(rooms.names).toEqual(["123", "123"]);
  });

  it("turn_rejects_missing_origin_without_fetch_metadata", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(123, "octo"), undefined, null),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden_origin" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual([]);
  });

  it("turn_rejects_cross_site_without_origin", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(123, "octo"), undefined, null, { "sec-fetch-site": "cross-site" }),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden_origin" });
    expect(fake.calls).toEqual([]);
    expect(rooms.names).toEqual([]);
  });

  it("turn_keeps_bearer_without_origin", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = githubStubs({ id: 456, login: "host-user" });
    const response = await handleTurn(
      request(undefined, "gho_valid", null),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      iceServers: [...UPSTREAM.iceServers, { urls: "stun:stun.cloudflare.com:3478" }],
      ttl: 14400,
    });
  });
});

describe("GET /turn bearer checks", () => {
  const withIp = { "CF-Connecting-IP": TEST_IP };

  function bearerRooms(): FakeTurnNamespace {
    return new FakeTurnNamespace(false, {
      "456": { devices: [{ uid: 456, login: "host-user" }], hasHost: true },
    });
  }

  function rejectedFetch() {
    return fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);
  }

  it("answers 401 for a rejected bearer", async () => {
    const rooms = bearerRooms();
    const fake = rejectedFetch();
    const response = await handleTurn(
      request(undefined, "gho_bad", ORIGIN, withIp),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(rooms.names).toEqual([]);
  });

  it("answers 401 for a token issued to another app", async () => {
    const rooms = bearerRooms();
    const fake = fakeFetch([
      { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } },
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    const response = await handleTurn(
      request(undefined, "gho_foreign", ORIGIN, withIp),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(rooms.names).toEqual([]);
  });

  it("answers 503 with Retry-After 30 when GitHub cannot be asked", async () => {
    const forbidden = fakeFetch([{ url: "api.github.com/user", status: 403, body: {} }]);
    const failing = fakeFetch([{ url: "api.github.com/user", status: 500, body: {} }]);
    const throwing = (async (): Promise<Response> => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    for (const fetchImpl of [forbidden.fetchImpl, failing.fetchImpl, throwing]) {
      const rooms = bearerRooms();
      const response = await handleTurn(
        request(undefined, "gho_flaky", ORIGIN, withIp),
        turnEnv(rooms),
        fetchImpl,
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "upstream" });
      expect(response.headers.get("retry-after")).toBe("30");
      expect(rooms.names).toEqual([]);
    }
  });

  it("answers 429 on the 11th rejection without asking GitHub", async () => {
    const rooms = bearerRooms();
    const limit = new FakeHostRateLimitNamespace();
    const env = turnEnv(rooms, limit);
    const fake = rejectedFetch();
    for (let index = 0; index < 10; index += 1) {
      const response = await handleTurn(
        request(undefined, "gho_bad", ORIGIN, withIp),
        env,
        fake.fetchImpl,
      );
      expect(response.status).toBe(401);
    }
    const before = fake.calls.length;
    const limited = await handleTurn(request(undefined, "gho_bad", ORIGIN, withIp), env, fake.fetchImpl);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(600);
    expect(fake.calls).toHaveLength(before);
    expect(rooms.names).toEqual([]);
    expect(limit.names.length).toBeGreaterThan(0);
  });

  it("leaves a different address unaffected", async () => {
    const rooms = bearerRooms();
    const env = turnEnv(rooms);
    const fake = rejectedFetch();
    for (let index = 0; index < 10; index += 1) {
      await handleTurn(request(undefined, "gho_bad", ORIGIN, withIp), env, fake.fetchImpl);
    }
    const before = fake.calls.length;
    const other = await handleTurn(
      request(undefined, "gho_bad", ORIGIN, { "CF-Connecting-IP": OTHER_IP }),
      env,
      fake.fetchImpl,
    );
    expect(other.status).toBe(401);
    expect(fake.calls).toHaveLength(before + 1);
    const spent = await handleTurn(request(undefined, "gho_bad", ORIGIN, withIp), env, fake.fetchImpl);
    expect(spent.status).toBe(429);
    expect(fake.calls).toHaveLength(before + 1);
  });

  it("counts a pass as nothing: the window slides past a success", async () => {
    const rooms = bearerRooms();
    const env = turnEnv(rooms);
    const rejected = rejectedFetch();
    const valid = githubStubs({ id: 456, login: "host-user" });
    for (let index = 0; index < 9; index += 1) {
      expect(
        (await handleTurn(request(undefined, "gho_bad", ORIGIN, withIp), env, rejected.fetchImpl))
          .status,
      ).toBe(401);
    }
    expect(
      (await handleTurn(request(undefined, "gho_valid", ORIGIN, withIp), env, valid.fetchImpl)).status,
    ).toBe(200);
    expect(
      (await handleTurn(request(undefined, "gho_bad", ORIGIN, withIp), env, rejected.fetchImpl))
        .status,
    ).toBe(401);
    const limited = await handleTurn(
      request(undefined, "gho_bad", ORIGIN, withIp),
      env,
      rejected.fetchImpl,
    );
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });
});

describe("GET /turn daily budget", () => {
  const resetToday = Date.UTC(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth(),
    new Date().getUTCDate() + 1,
  );

  async function mint(cookie: string, env: TurnEnv, fetchImpl: typeof fetch): Promise<Response> {
    return handleTurn(request(cookie), env, fetchImpl);
  }

  it("refuses past the total cap with 429 daily_limited and mints nothing", async () => {
    const rooms = new FakeTurnNamespace(true);
    const daily = new FakeTurnDailyNamespace();
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), daily, {
      TURN_DAILY_MAX: "3",
      TURN_DAILY_PER_ACCOUNT_MAX: "10",
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const first = await sessionCookie(111, "first");
    const second = await sessionCookie(222, "second");
    const third = await sessionCookie(333, "third");
    expect((await mint(first, env, fake.fetchImpl)).status).toBe(200);
    expect((await mint(second, env, fake.fetchImpl)).status).toBe(200);
    expect((await mint(third, env, fake.fetchImpl)).status).toBe(200);
    const before = fake.calls.length;
    const limited = await mint(await sessionCookie(444, "fourth"), env, fake.fetchImpl);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "daily_limited", resetAt: resetToday });
    expect(fake.calls).toHaveLength(before);
    expect(daily.names).toContain("turn-daily");
  });

  it("refuses past the per-account cap with 429 per_account_limited while others still mint", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "100",
      TURN_DAILY_PER_ACCOUNT_MAX: "2",
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const cookie = await sessionCookie(111, "first");
    expect((await mint(cookie, env, fake.fetchImpl)).status).toBe(200);
    expect((await mint(cookie, env, fake.fetchImpl)).status).toBe(200);
    const before = fake.calls.length;
    const limited = await mint(cookie, env, fake.fetchImpl);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "per_account_limited", resetAt: resetToday });
    expect(fake.calls).toHaveLength(before);
    expect((await mint(await sessionCookie(222, "second"), env, fake.fetchImpl)).status).toBe(200);
  });

  it("counts only successful mints: a refused request records nothing", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "100",
      TURN_DAILY_PER_ACCOUNT_MAX: "1",
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const cookie = await sessionCookie(111, "first");
    expect((await mint(cookie, env, fake.fetchImpl)).status).toBe(200);
    expect((await mint(cookie, env, fake.fetchImpl)).status).toBe(429);
    // The refused mint recorded no hourly grant either: one POST, not two.
    expect(rooms.grantCalls.filter((call) => call.method === "POST")).toHaveLength(1);
    // And the daily total holds one grant, so a second account still mints.
    expect((await mint(await sessionCookie(222, "second"), env, fake.fetchImpl)).status).toBe(200);
  });

  it("an hourly refusal consumes no daily budget", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "21",
      TURN_DAILY_PER_ACCOUNT_MAX: "100",
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const cookie = await sessionCookie(111, "first");
    for (let index = 0; index < 20; index += 1) {
      expect((await mint(cookie, env, fake.fetchImpl)).status).toBe(200);
    }
    // The hourly window refuses the 21st before the daily counter is asked.
    const hourly = await mint(cookie, env, fake.fetchImpl);
    expect(hourly.status).toBe(429);
    expect(await hourly.json()).toEqual({ error: "rate_limited" });
    // The refused request counted against nothing: the last daily grant still mints.
    expect((await mint(await sessionCookie(222, "second"), env, fake.fetchImpl)).status).toBe(200);
  });

  it("falls back to the documented defaults on malformed overrides", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "bogus",
      TURN_DAILY_PER_ACCOUNT_MAX: "0",
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    expect((await mint(await sessionCookie(111, "first"), env, fake.fetchImpl)).status).toBe(200);
  });

  it("answers 503 without minting when the count cannot be read", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new BrokenTurnDailyNamespace());
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await mint(await sessionCookie(111, "first"), env, fake.fetchImpl);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "daily_limited", resetAt: resetToday });
    expect(fake.calls).toEqual([]);
  });

  it("answers 503 without minting when the daily binding is missing", async () => {
    const rooms = new FakeTurnNamespace(true);
    const withoutDaily = turnEnv(rooms);
    delete withoutDaily.TURN_DAILY;
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await mint(await sessionCookie(111, "first"), withoutDaily, fake.fetchImpl);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "daily_limited", resetAt: resetToday });
    expect(fake.calls).toEqual([]);
  });

  it("logs and pushes once when the total first reaches 80% of the global cap", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "10",
      TURN_DAILY_PER_ACCOUNT_MAX: "10",
      TURN_ALERT_LOGIN: "operator",
    });
    const fake = fakeFetch([
      { url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM },
      { url: "api.github.com/users/operator", status: 200, body: { id: 777, login: "operator" } },
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let uid = 1; uid <= 7; uid += 1) {
        expect((await mint(await sessionCookie(uid, `user${uid}`), env, fake.fetchImpl)).status).toBe(200);
      }
      expect(fake.calls.filter((url) => url.includes("api.github.com/users/operator"))).toHaveLength(0);
      expect((await mint(await sessionCookie(8, "user8"), env, fake.fetchImpl)).status).toBe(200);
      // The 8th of 10 is the first at 80%: one log, one uid lookup, one room fan-out.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("remote: TURN daily total 8/10"));
      expect(fake.calls.filter((url) => url.includes("api.github.com/users/operator"))).toHaveLength(1);
      expect(rooms.names).toContain("777");
      expect(rooms.probed.filter((path) => path === INTERNAL_NOTIFY_PATH)).toHaveLength(1);
      expect((await mint(await sessionCookie(9, "user9"), env, fake.fetchImpl)).status).toBe(200);
      expect((await mint(await sessionCookie(10, "user10"), env, fake.fetchImpl)).status).toBe(200);
      expect(fake.calls.filter((url) => url.includes("api.github.com/users/operator"))).toHaveLength(1);
      expect(rooms.probed.filter((path) => path === INTERNAL_NOTIFY_PATH)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("logs without pushing when no alert account is configured", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "10",
      TURN_DAILY_PER_ACCOUNT_MAX: "10",
      TURN_ALERT_LOGIN: "   ",
    });
    const fake = fakeFetch([
      { url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM },
      { url: "api.github.com/users/", status: 200, body: { id: 777, login: "operator" } },
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let uid = 1; uid <= 8; uid += 1) {
        expect((await mint(await sessionCookie(uid, `user${uid}`), env, fake.fetchImpl)).status).toBe(200);
      }
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("remote: TURN daily total 8/10"));
      expect(fake.calls.filter((url) => url.includes("api.github.com/users/"))).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it("refunds the daily slot and restores the 80% alert when Cloudflare fails", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "5",
      TURN_DAILY_PER_ACCOUNT_MAX: "5",
      TURN_ALERT_LOGIN: "operator",
    });
    const okFetch = fakeFetch([
      { url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM },
      { url: "api.github.com/users/operator", status: 200, body: { id: 777, login: "operator" } },
    ]);
    const failFetch = fakeFetch([
      { url: "credentials/generate-ice-servers", status: 500, body: { error: "boom" } },
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let uid = 1; uid <= 3; uid += 1) {
        expect((await mint(await sessionCookie(uid, `user${uid}`), env, okFetch.fetchImpl)).status).toBe(200);
      }
      // 4th of 5 hits 80%, then Cloudflare fails: slot and alertSent must roll back.
      expect((await mint(await sessionCookie(4, "user4"), env, failFetch.fetchImpl)).status).toBe(502);
      expect(warn).not.toHaveBeenCalled();
      // Next mint is still the 4th of 5 and fires the 80% alert.
      expect((await mint(await sessionCookie(5, "user5"), env, okFetch.fetchImpl)).status).toBe(200);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("remote: TURN daily total 4/5"));
      expect(rooms.probed.filter((path) => path === INTERNAL_NOTIFY_PATH)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("counts host bearer mints against the same daily budget", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeHostRateLimitNamespace(), new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "1",
      TURN_DAILY_PER_ACCOUNT_MAX: "10",
    });
    const fake = githubStubs({ id: 456, login: "host-user" });
    expect((await handleTurn(request(undefined, "gho_valid"), env, fake.fetchImpl)).status).toBe(200);
    const refused = await mint(await sessionCookie(111, "browser"), env, fake.fetchImpl);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "daily_limited", resetAt: resetToday });
  });
});

describe("minted credentials are filed on the caller's room", () => {
  it("files identifiers with the session jti and declared device, never the secret", async () => {
    const rooms = new FakeTurnNamespace(true);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(123, "octo"), undefined, ORIGIN, {}, "/turn?device_id=dev-1"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(rooms.issued).toHaveLength(1);
    expect(rooms.issued[0]?.room).toBe("123");
    const params = new URLSearchParams(rooms.issued[0]?.query);
    expect(params.get("ids")).toBe("user");
    expect(params.get("device")).toBe("dev-1");
    expect(params.get("jti")).not.toBeNull();
    expect(params.get("owner")).toBeNull();
    expect(Number(params.get("exp"))).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(rooms.issued[0]?.query).not.toContain("pass");
  });

  it("files a guest's mint on its own room with the owner it was issued for", async () => {
    const rooms = new FakeTurnNamespace(false, {
      "100": { invites: [{ uid: 333, expires: Math.floor(Date.now() / 1000) + 3600 }], hasHost: true },
    });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const response = await handleTurn(
      request(await sessionCookie(333, "invited"), undefined, ORIGIN, {}, "/turn?owner=100"),
      turnEnv(rooms),
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(rooms.issued).toHaveLength(1);
    expect(rooms.issued[0]?.room).toBe("333");
    expect(new URLSearchParams(rooms.issued[0]?.query).get("owner")).toBe("100");
  });
});
