// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth.js";
import { __clearHostCache } from "../src/github.js";
import { INTERNAL_NOTIFY_PATH } from "../src/room-notify.js";
import { handleTurn, type TurnEnv } from "../src/turn.js";
import type { TurnDailyNamespace } from "../src/turn-daily.js";
import {
  BrokenTurnDailyNamespace,
  FakeTurnDailyNamespace,
  FakeTurnNamespace,
  fakeFetch,
  FakeHostRateLimitNamespace,
} from "./fakes.js";

const ORIGIN = "https://remote.univerlab.org";
const SECRET = "test-session-secret-that-is-long-enough";
const UPSTREAM = { iceServers: [{ urls: "turn:turn.example:3478", username: "user", credential: "pass" }] };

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

function request(cookie?: string, token?: string, origin: string | null = ORIGIN, extra: Record<string, string> = {}, path = "/turn"): Request {
  const headers = new Headers();
  if (cookie !== undefined) headers.set("cookie", cookie);
  if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
  if (origin !== null) headers.set("origin", origin);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return new Request(new URL(path, ORIGIN), { headers });
}

async function sessionCookie(uid: number, login: string): Promise<string> {
  const session = await signSession(uid, login, SECRET, Math.floor(Date.now() / 1000));
  return `__Host-cr_session=${session}`;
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

describe("GET /turn daily budget", () => {
  const resetToday = Date.UTC(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth(),
    new Date().getUTCDate() + 1,
  );

  async function mint(
    cookie: string,
    env: TurnEnv,
    fetchImpl: typeof fetch,
    device?: string,
  ): Promise<Response> {
    const path = device === undefined ? "/turn" : `/turn?device_id=${device}`;
    return handleTurn(request(cookie, undefined, ORIGIN, {}, path), env, fetchImpl);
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
    expect((await mint(cookie, env, fake.fetchImpl, "dev-1")).status).toBe(200);
    expect((await mint(cookie, env, fake.fetchImpl, "dev-2")).status).toBe(200);
    const before = fake.calls.length;
    const limited = await mint(cookie, env, fake.fetchImpl, "dev-3");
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
    expect((await mint(cookie, env, fake.fetchImpl, "dev-1")).status).toBe(200);
    expect((await mint(cookie, env, fake.fetchImpl, "dev-2")).status).toBe(429);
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
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("remote: TURN daily total"));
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

