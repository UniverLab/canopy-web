// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from "vitest";
import { signSession } from "../src/auth.js";
import { sha256Hex } from "../src/codec.js";
import { __clearHostCache } from "../src/github.js";
import { HOST_REJECTED_PATH, HOST_SEEN_PATH } from "../src/protocol.js";
import { handleHostAuthRequest, type HostAuthMaps } from "../src/room-host-auth.js";
import { handleDeviceWs, handleHostWs, type RoomNamespace, type RoomStub, type WsEnv } from "../src/ws.js";
import { fakeFetch, FakeHostRateLimitNamespace } from "./fakes.js";

const ORIGIN = "https://remote.univerlab.org";
const SECRET = "test-session-secret-that-is-long-enough";
const HOST_ID = "0123456789abcdef";
const TEST_IP = "203.0.113.7";
const OTHER_IP = "198.51.100.9";

/**
 * A room binding that routes by name: the host directory runs the real
 * `handleHostAuthRequest` handler over an in-memory map, uid rooms
 * record rejections and forward the upgrade. Seed `directoryMaps` with
 * known host ids (or call `seedDirectory`) before a 401 test.
 */
class FakeNamespace implements RoomNamespace {
  names: string[] = [];
  forwarded: Request[] = [];
  seen: Array<Record<string, string>> = [];
  rejected: Array<Record<string, string>> = [];
  directoryMaps: HostAuthMaps = { rejected: {}, directory: {} };

  async seedDirectory(hostId: string, uid: number, label: string, token?: string): Promise<void> {
    const entry = { uid, label, seen_at: Math.floor(Date.now() / 1000) } as HostAuthMaps["directory"][string];
    if (token !== undefined) {
      entry.token_hash = await sha256Hex(token);
    }
    this.directoryMaps.directory[hostId] = entry;
  }

  idFromName(name: string): unknown {
    this.names.push(name);
    return name;
  }

  get(id: unknown): RoomStub {
    if ((id as string) === "host-directory") {
      return {
        fetch: (request: Request): Promise<Response> => {
          const url = new URL(request.url);
          if (url.pathname === HOST_SEEN_PATH) {
            this.seen.push(Object.fromEntries(url.searchParams.entries()));
          }
          const response = handleHostAuthRequest(request, this.directoryMaps, () => {}, () => {});
          return Promise.resolve(response ?? new Response("{}", { status: 404 }));
        },
      };
    }
    return {
      fetch: (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        if (url.pathname === HOST_REJECTED_PATH) {
          this.rejected.push(Object.fromEntries(url.searchParams.entries()));
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        this.forwarded.push(request);
        return Promise.resolve(new Response("forwarded"));
      },
    };
  }
}

function setup(): { namespace: FakeNamespace; limit: FakeHostRateLimitNamespace; env: WsEnv } {
  const namespace = new FakeNamespace();
  const limit = new FakeHostRateLimitNamespace();
  return {
    namespace,
    limit,
    env: {
      USER_ROOM: namespace,
      SESSION_SECRET: SECRET,
      GITHUB_CLIENT_ID: "test-client-id",
      GITHUB_CLIENT_SECRET: "test-client-secret",
      HOST_RATE_LIMIT: limit,
    },
  };
}

function deviceRequest(cookie?: string, origin: string | null = ORIGIN): Request {
  const headers = new Headers({ upgrade: "websocket" });
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  if (origin !== null) {
    headers.set("origin", origin);
  }
  return new Request(new URL("/ws/device", ORIGIN), { headers });
}

function hostRequest(options: {
  token?: string;
  hostId?: string;
  label?: string;
  ip?: string | null;
}): Request {
  const headers = new Headers({ upgrade: "websocket" });
  if (options.token !== undefined) {
    headers.set("authorization", `Bearer ${options.token}`);
  }
  if (options.hostId !== undefined) {
    headers.set("x-canopy-host-id", options.hostId);
  }
  if (options.label !== undefined) {
    headers.set("x-canopy-host-label", options.label);
  }
  // Every host request carries its client address unless the test
  // explicitly passes `ip: null`, like an edge without the header.
  if (options.ip !== null) {
    headers.set("CF-Connecting-IP", options.ip ?? TEST_IP);
  }
  return new Request(new URL("/ws/host", ORIGIN), { headers });
}

const githubUser = (id = 456, login = "host-user") =>
  fakeFetch([
    { url: "api.github.com/user", status: 200, body: { id, login } },
    { url: "applications/", status: 200, body: { user: { id, login } } },
  ]);

const githubReject = () =>
  fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);

beforeEach(() => {
  __clearHostCache();
});

describe("GET /ws/device", () => {
  it("forwards a valid session to its own room", async () => {
    const { namespace, env } = setup();
    const session = await signSession(789, "octo", SECRET, Math.floor(Date.now() / 1000));
    const response = await handleDeviceWs(deviceRequest(`__Host-cr_session=${session}; other=1`), env);
    expect(response.status).toBe(200);
    expect(namespace.names).toEqual(["789"]);
    const forwarded = namespace.forwarded[0] as Request;
    expect(forwarded.headers.get("x-relay-role")).toBe("device");
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(forwarded.headers.get("authorization")).toBeNull();
  });

  it("forwards a legacy cr_session cookie on plaintext http", async () => {
    const { namespace, env } = setup();
    const session = await signSession(789, "octo", SECRET, Math.floor(Date.now() / 1000));
    const headers = new Headers({
      upgrade: "websocket",
      origin: ORIGIN,
      cookie: `cr_session=${session}`,
    });
    const response = await handleDeviceWs(new Request(new URL("/ws/device", "http://127.0.0.1/"), { headers }), env);
    expect(response.status).toBe(200);
    expect(namespace.names).toEqual(["789"]);
  });

  it("answers 401 without a session or with a forged or expired one", async () => {
    const { namespace, env } = setup();
    const now = Math.floor(Date.now() / 1000);
    const forged = await signSession(789, "octo", "wrong-secret", now);
    const expired = await signSession(789, "octo", SECRET, now - 2592000 - 60);
    for (const cookie of [undefined, "__Host-cr_session=forged.value", `__Host-cr_session=${forged}`, `__Host-cr_session=${expired}`]) {
      const response = await handleDeviceWs(deviceRequest(cookie), env);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
    expect(namespace.names).toEqual([]);
  });
});

describe("GET /ws/host", () => {
  it("forwards a verified host with relay headers and no credentials", async () => {
    const { namespace, env } = setup();
    const fake = githubUser();
    const response = await handleHostWs(
      hostRequest({ token: "gho_valid", hostId: HOST_ID, label: "devbox" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(namespace.names).toEqual(["host-directory", "456"]);
    const forwarded = namespace.forwarded[0] as Request;
    expect(forwarded.headers.get("x-relay-role")).toBe("host");
    expect(forwarded.headers.get("x-relay-host-id")).toBe(HOST_ID);
    expect(forwarded.headers.get("x-relay-label")).toBe("devbox");
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(forwarded.headers.get("authorization")).toBeNull();
  });

  it("answers 401 for a missing, malformed or rejected bearer", async () => {
    const { namespace, limit, env } = setup();
    const rejected = githubReject();
    const malformed = new Request(new URL("/ws/host", ORIGIN), {
      headers: { authorization: "Token gho_valid", "x-canopy-host-id": HOST_ID, "x-canopy-host-label": "devbox" },
    });
    for (const req of [
      hostRequest({ hostId: HOST_ID, label: "devbox" }),
      malformed,
      hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
    ]) {
      const response = await handleHostWs(req, env, rejected.fetchImpl);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
    // Only the verified-shaped request reaches GitHub and checks the
    // directory; the host is unknown, so no owner room is touched and
    // no rejection is recorded.
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
    // The malformed shapes never reach the limiter either: one check plus
    // one record, both for the rejected bearer.
    expect(limit.names).toEqual([TEST_IP, TEST_IP]);
  });

  it("answers 400 for a host id that is not 16 lowercase hex", async () => {
    const { env } = setup();
    const fake = githubUser();
    for (const hostId of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "not-a-host-id"]) {
      const response = await handleHostWs(
        hostRequest({ token: "gho_valid", hostId, label: "devbox" }),
        env,
        fake.fetchImpl,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "bad_host_id" });
    }
    expect(fake.calls).toEqual([]);
  });

  it("answers 400 for a missing, empty or overlong label", async () => {
    const { env } = setup();
    const fake = githubUser();
    for (const label of ["", "x".repeat(65)]) {
      const response = await handleHostWs(
        hostRequest({ token: "gho_valid", hostId: HOST_ID, label }),
        env,
        fake.fetchImpl,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "bad_label" });
    }
    const missing = await handleHostWs(
      hostRequest({ token: "gho_valid", hostId: HOST_ID }),
      env,
      fake.fetchImpl,
    );
    expect(missing.status).toBe(400);
    expect(fake.calls).toEqual([]);
  });

  it("caches a verified token and skips GitHub on the second call", async () => {
    const { namespace, env } = setup();
    const fake = githubUser();
    const first = await handleHostWs(
      hostRequest({ token: "gho_valid", hostId: HOST_ID, label: "devbox" }),
      env,
      fake.fetchImpl,
    );
    const second = await handleHostWs(
      hostRequest({ token: "gho_valid", hostId: HOST_ID, label: "devbox" }),
      env,
      fake.fetchImpl,
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(fake.calls.filter((url) => url.includes("api.github.com/user"))).toHaveLength(1);
    expect(namespace.names).toEqual(["host-directory", "456", "host-directory", "456"]);
  });
});

describe("host sign-in expiry", () => {
  it("records nothing for a junk token with a known host id", async () => {
    const { namespace, limit, env } = setup();
    await namespace.seedDirectory(HOST_ID, 456, "devbox", "gho_real_token");
    const rejected = githubReject();
    const response = await handleHostWs(
      hostRequest({ token: "gho_junk", hostId: HOST_ID, label: "evil-label" }),
      env,
      rejected.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    // Directory was checked for a token-hash match, which failed: no owner room is touched.
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
    expect(namespace.seen).toEqual([]);
    // The failure still counts against the address.
    expect(limit.names).toEqual([TEST_IP, TEST_IP]);
  });

  it("records a rejection for a real revoked host (bare 401 matching its stored token hash), with the registered label", async () => {
    const { namespace, env } = setup();
    const valid = githubUser(456, "host-user");
    const connected = await handleHostWs(
      hostRequest({ token: "gho_real", hostId: HOST_ID, label: "devbox" }),
      env,
      valid.fetchImpl,
    );
    expect(connected.status).toBe(200);
    const stored = namespace.directoryMaps.directory[HOST_ID];
    expect(stored?.token_hash).toBe(await sha256Hex("gho_real"));
    expect(stored?.token_hash).not.toBe("gho_real");

    // Token is revoked on GitHub: /user answers 401.
    __clearHostCache();
    const revoked = githubReject();

    // A stranger with a junk token against the same host id still changes nothing.
    const stranger = await handleHostWs(
      hostRequest({ token: "gho_junk", hostId: HOST_ID, label: "evil-label" }),
      env,
      revoked.fetchImpl,
    );
    expect(stranger.status).toBe(401);
    expect(namespace.rejected).toEqual([]);

    // The real host presenting its revoked token IS marked needs_login with its registered label.
    const response = await handleHostWs(
      hostRequest({ token: "gho_real", hostId: HOST_ID, label: "evil-label" }),
      env,
      revoked.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(namespace.rejected).toHaveLength(1);
    const row = namespace.rejected[0] as Record<string, string>;
    expect(row["host_id"]).toBe(HOST_ID);
    expect(row["label"]).toBe("devbox");
    expect(Number(row["rejected_at"])).toBeGreaterThan(0);
  });

  it("records nothing for a legacy directory row without a token hash on bare 401", async () => {
    const { namespace, env } = setup();
    await namespace.seedDirectory(HOST_ID, 456, "devbox");
    const rejected = githubReject();
    const response = await handleHostWs(
      hostRequest({ token: "gho_expired", hostId: HOST_ID, label: "evil-label" }),
      env,
      rejected.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
  });

  it("ignores an old revoked token once the host has rotated to a new verified token", async () => {
    const { namespace, env } = setup();
    const valid = githubUser(456, "host-user");
    expect(
      (await handleHostWs(hostRequest({ token: "gho_old", hostId: HOST_ID, label: "devbox" }), env, valid.fetchImpl))
        .status,
    ).toBe(200);
    expect(
      (await handleHostWs(hostRequest({ token: "gho_new", hostId: HOST_ID, label: "devbox" }), env, valid.fetchImpl))
        .status,
    ).toBe(200);

    __clearHostCache();
    const revoked = githubReject();
    expect(
      (await handleHostWs(hostRequest({ token: "gho_old", hostId: HOST_ID, label: "devbox" }), env, revoked.fetchImpl))
        .status,
    ).toBe(401);
    expect(namespace.rejected).toEqual([]);

    expect(
      (await handleHostWs(hostRequest({ token: "gho_new", hostId: HOST_ID, label: "evil-label" }), env, revoked.fetchImpl))
        .status,
    ).toBe(401);
    expect(namespace.rejected).toHaveLength(1);
    expect((namespace.rejected[0] as Record<string, string>)["label"]).toBe("devbox");
  });

  it("answers 401 and records a rejection for a token issued to another app, with the registered label", async () => {
    const { namespace, env } = setup();
    await namespace.seedDirectory(HOST_ID, 456, "devbox", "gho_real");
    const fake = fakeFetch([
      { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } },
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    const response = await handleHostWs(
      hostRequest({ token: "gho_foreign", hostId: HOST_ID, label: "evil-label" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fake.missing).toEqual([]);
    expect(namespace.rejected).toHaveLength(1);
    const row = namespace.rejected[0] as Record<string, string>;
    expect(row["host_id"]).toBe(HOST_ID);
    // The caller's label is ignored: the room stores what the host registered.
    expect(row["label"]).toBe("devbox");
    expect(Number(row["rejected_at"])).toBeGreaterThan(0);
    expect(namespace.seen).toEqual([]);
  });

  it("answers 401 and records a rejection for an app check naming another user, with the registered label", async () => {
    const { namespace, env } = setup();
    await namespace.seedDirectory(HOST_ID, 456, "devbox", "gho_real");
    const fake = fakeFetch([
      { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } },
      { url: "applications/", status: 200, body: { user: { id: 999, login: "someone-else" } } },
    ]);
    const response = await handleHostWs(
      hostRequest({ token: "gho_wrong_user", hostId: HOST_ID, label: "evil-label" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fake.missing).toEqual([]);
    expect(namespace.rejected).toHaveLength(1);
    const row = namespace.rejected[0] as Record<string, string>;
    expect(row["host_id"]).toBe(HOST_ID);
    expect(row["label"]).toBe("devbox");
    expect(namespace.seen).toEqual([]);
  });

  it("records nothing when the attested uid is not the host id's owner", async () => {
    const { namespace, env } = setup();
    await namespace.seedDirectory(HOST_ID, 999, "other-box", "gho_other_real");
    const fake = fakeFetch([
      { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } },
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    const response = await handleHostWs(
      hostRequest({ token: "gho_foreign", hostId: HOST_ID, label: "evil-label" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
    expect(namespace.seen).toEqual([]);
  });

  it("records nothing on 401 for an unknown host", async () => {
    const { namespace, env } = setup();
    const rejected = githubReject();
    const response = await handleHostWs(
      hostRequest({ token: "gho_expired", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
    expect(namespace.seen).toEqual([]);
  });

  it("answers 503 with Retry-After 30 when GitHub cannot be asked", async () => {
    const forbidden = fakeFetch([{ url: "api.github.com/user", status: 403, body: { message: "Nope" } }]);
    const failing = fakeFetch([{ url: "api.github.com/user", status: 500, body: { message: "Down" } }]);
    const throwing = (async (): Promise<Response> => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    for (const fetchImpl of [forbidden.fetchImpl, failing.fetchImpl, throwing]) {
      const { namespace, limit, env } = setup();
      const response = await handleHostWs(
        hostRequest({ token: "gho_flaky", hostId: HOST_ID, label: "devbox" }),
        env,
        fetchImpl,
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "upstream" });
      expect(response.headers.get("retry-after")).toBe("30");
      expect(namespace.names).toEqual([]);
      expect(namespace.rejected).toEqual([]);
      expect(namespace.seen).toEqual([]);
      // An outage counts nothing against the address.
      expect(limit.names).toEqual([TEST_IP]);
    }
  });

  it("records the directory on success", async () => {
    const { namespace, env } = setup();
    const fake = githubUser(456, "host-user");
    const response = await handleHostWs(
      hostRequest({ token: "gho_fresh", hostId: HOST_ID, label: "devbox" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(namespace.names).toEqual(["host-directory", "456"]);
    expect(namespace.seen).toEqual([
      {
        host_id: HOST_ID,
        uid: "456",
        label: "devbox",
        token_hash: await sha256Hex("gho_fresh"),
      },
    ]);
    expect(namespace.rejected).toEqual([]);
  });
});

describe("host bearer rate limiting", () => {
  it("answers 429 on the 11th rejection without asking GitHub", async () => {
    const { namespace, limit, env } = setup();
    const rejected = githubReject();
    for (let index = 0; index < 10; index += 1) {
      const response = await handleHostWs(
        hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
        env,
        rejected.fetchImpl,
      );
      expect(response.status).toBe(401);
    }
    const before = rejected.calls.length;
    const limited = await handleHostWs(
      hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(600);
    // Each of the 10 bare 401s checks the directory once (no owner room
    // is touched); the 11th never reaches GitHub or any room.
    expect(rejected.calls).toHaveLength(before);
    expect(namespace.names).toEqual(Array(10).fill("host-directory"));
    expect(limit.names.length).toBeGreaterThan(0);
  });

  it("leaves a different address unaffected", async () => {
    const { env } = setup();
    const rejected = githubReject();
    for (let index = 0; index < 10; index += 1) {
      await handleHostWs(
        hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
        env,
        rejected.fetchImpl,
      );
    }
    const before = rejected.calls.length;
    const other = await handleHostWs(
      hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox", ip: OTHER_IP }),
      env,
      rejected.fetchImpl,
    );
    expect(other.status).toBe(401);
    expect(await other.json()).toEqual({ error: "unauthorized" });
    expect(rejected.calls).toHaveLength(before + 1);
    // The spent address stays spent.
    const spent = await handleHostWs(
      hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(spent.status).toBe(429);
    expect(rejected.calls).toHaveLength(before + 1);
  });

  it("counts a pass as nothing: nine failures, a success, then the tenth failure still brakes", async () => {
    const { env } = setup();
    const rejected = githubReject();
    const valid = githubUser();
    for (let index = 0; index < 9; index += 1) {
      expect(
        (
          await handleHostWs(
            hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
            env,
            rejected.fetchImpl,
          )
        ).status,
      ).toBe(401);
    }
    const pass = await handleHostWs(
      hostRequest({ token: "gho_valid", hostId: HOST_ID, label: "devbox" }),
      env,
      valid.fetchImpl,
    );
    expect(pass.status).toBe(200);
    const tenth = await handleHostWs(
      hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(tenth.status).toBe(401);
    const limited = await handleHostWs(
      hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });

  it("skips the limiter without a client address: failures never brake", async () => {
    const { env } = setup();
    const rejected = githubReject();
    for (let index = 0; index < 11; index += 1) {
      const response = await handleHostWs(
        hostRequest({ token: "gho_bad", hostId: HOST_ID, label: "devbox", ip: null }),
        env,
        rejected.fetchImpl,
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
    expect(rejected.calls.filter((url) => url.includes("api.github.com/user"))).toHaveLength(11);
  });
});
