// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from "vitest";
import { signSession } from "../src/auth.js";
import { __clearHostCache } from "../src/github.js";
import { HOST_LOOKUP_PATH, HOST_REJECTED_PATH } from "../src/protocol.js";
import { handleDeviceWs, handleHostWs, type RoomNamespace, type RoomStub, type WsEnv } from "../src/ws.js";
import { fakeFetch } from "./fakes.js";

const ORIGIN = "https://remote.univerlab.org";
const SECRET = "test-session-secret-that-is-long-enough";
const HOST_ID = "0123456789abcdef";

/**
 * A room binding that routes by name: the host directory answers lookups
 * and records seen hosts, uid rooms record rejections and forward the
 * upgrade. Seed `directory` with known host ids before a 401 test.
 */
class FakeNamespace implements RoomNamespace {
  names: string[] = [];
  forwarded: Request[] = [];
  seen: Array<Record<string, string>> = [];
  rejected: Array<Record<string, string>> = [];
  directory = new Map<string, { uid: number; label: string }>();

  idFromName(name: string): unknown {
    this.names.push(name);
    return name;
  }

  get(id: unknown): RoomStub {
    if ((id as string) === "host-directory") {
      return {
        fetch: (request: Request): Promise<Response> => {
          const url = new URL(request.url);
          if (url.pathname === HOST_LOOKUP_PATH) {
            const entry = this.directory.get(url.searchParams.get("host_id") ?? "");
            if (entry === undefined) {
              return Promise.resolve(new Response(JSON.stringify({ error: "unknown" }), { status: 404 }));
            }
            return Promise.resolve(new Response(JSON.stringify(entry), { status: 200 }));
          }
          this.seen.push(Object.fromEntries(url.searchParams.entries()));
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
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

function setup(): { namespace: FakeNamespace; env: WsEnv } {
  const namespace = new FakeNamespace();
  return {
    namespace,
    env: {
      USER_ROOM: namespace,
      SESSION_SECRET: SECRET,
      GITHUB_CLIENT_ID: "test-client-id",
      GITHUB_CLIENT_SECRET: "test-client-secret",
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

function hostRequest(options: { token?: string; hostId?: string; label?: string }): Request {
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
  return new Request(new URL("/ws/host", ORIGIN), { headers });
}

const githubUser = (id = 456, login = "host-user") =>
  fakeFetch([
    { url: "api.github.com/user", status: 200, body: { id, login } },
    { url: "applications/", status: 200, body: { user: { id, login } } },
  ]);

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
    const expired = await signSession(789, "octo", SECRET, now - 50000);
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
    const { namespace, env } = setup();
    const rejected = fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);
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
    // Only the verified-shaped request reaches GitHub; the 401 consults
    // the directory, which knows nothing, so no rejection is recorded.
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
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
  it("records a rejection on 401 for a known host", async () => {
    const { namespace, env } = setup();
    namespace.directory.set(HOST_ID, { uid: 456, label: "devbox" });
    const rejected = fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);
    const response = await handleHostWs(
      hostRequest({ token: "gho_expired_known", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(namespace.names).toEqual(["host-directory", "456"]);
    expect(namespace.rejected).toHaveLength(1);
    const row = namespace.rejected[0] as Record<string, string>;
    expect(row["host_id"]).toBe(HOST_ID);
    expect(row["label"]).toBe("devbox");
    expect(Number(row["rejected_at"])).toBeGreaterThan(0);
  });

  it("answers 401 and records a rejection for a token issued to another app", async () => {
    const { namespace, env } = setup();
    namespace.directory.set(HOST_ID, { uid: 456, label: "devbox" });
    const fake = fakeFetch([
      { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } },
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    const response = await handleHostWs(
      hostRequest({ token: "gho_foreign", hostId: HOST_ID, label: "devbox" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fake.missing).toEqual([]);
    expect(namespace.rejected).toHaveLength(1);
    expect(namespace.seen).toEqual([]);
  });

  it("records nothing on 401 for an unknown host", async () => {
    const { namespace, env } = setup();
    const rejected = fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);
    const response = await handleHostWs(
      hostRequest({ token: "gho_expired_unknown", hostId: HOST_ID, label: "devbox" }),
      env,
      rejected.fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(namespace.names).toEqual(["host-directory"]);
    expect(namespace.rejected).toEqual([]);
    expect(namespace.seen).toEqual([]);
  });

  it("answers 503 on upstream failure without touching a room", async () => {
    const failing = fakeFetch([{ url: "api.github.com/user", status: 500, body: { message: "Down" } }]);
    const throwing = (async (): Promise<Response> => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    for (const fetchImpl of [failing.fetchImpl, throwing]) {
      const { namespace, env } = setup();
      const response = await handleHostWs(
        hostRequest({ token: "gho_upstream", hostId: HOST_ID, label: "devbox" }),
        env,
        fetchImpl,
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "upstream" });
      expect(namespace.names).toEqual([]);
      expect(namespace.rejected).toEqual([]);
      expect(namespace.seen).toEqual([]);
    }
  });

  it("records the directory on success", async () => {
    const { namespace, env } = setup();
    const fake = githubUser(456, "host-user");
    const response = await handleHostWs(
      hostRequest({ token: "gho_fresh_seen", hostId: HOST_ID, label: "devbox" }),
      env,
      fake.fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(namespace.names).toEqual(["host-directory", "456"]);
    expect(namespace.seen).toEqual([{ host_id: HOST_ID, uid: "456", label: "devbox" }]);
    expect(namespace.rejected).toEqual([]);
  });
});
