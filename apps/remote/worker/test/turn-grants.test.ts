// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth.js";
import { __clearHostCache } from "../src/github.js";
import { handleTurn, type TurnEnv } from "../src/turn.js";
import type { TurnDailyNamespace } from "../src/turn-daily.js";
import {
  FakeHostRateLimitNamespace,
  FakeTurnDailyNamespace,
  FakeTurnNamespace,
  fakeFetch,
} from "./fakes.js";

const ORIGIN = "https://remote.univerlab.org";
const SECRET = "test-session-secret-that-is-long-enough";
const TOKEN = "gho_valid";
const TEST_IP = "203.0.113.7";
const BASE = Date.UTC(2026, 11, 22, 12, 0, 0);
const RESET = Date.UTC(2026, 11, 23);
const UPSTREAM = {
  iceServers: [{ urls: "turn:turn.example:3478", username: "turn-user-abc", credential: "cred-secret-xyz" }],
};

let nowMs = BASE;

function turnEnv(
  rooms: FakeTurnNamespace,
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
    HOST_RATE_LIMIT: new FakeHostRateLimitNamespace(),
    TURN_DAILY_MAX: "100",
    TURN_DAILY_PER_ACCOUNT_MAX: "100",
    ...extra,
  };
}

async function sessionCookie(uid: number, login: string): Promise<string> {
  const session = await signSession(uid, login, SECRET, Math.floor(nowMs / 1000));
  return `__Host-cr_session=${session}`;
}

function browserRequest(
  cookie: string,
  device: string,
  extra: Record<string, string> = {},
  signal?: AbortSignal,
): Request {
  const headers = new Headers({ cookie, origin: ORIGIN });
  for (const [name, value] of Object.entries(extra)) {
    headers.set(name, value);
  }
  const init: RequestInit = { headers };
  if (signal !== undefined) {
    init.signal = signal;
  }
  return new Request(new URL(`/turn?device_id=${device}`, ORIGIN), init);
}

function hostRequest(signal?: AbortSignal): Request {
  const headers = new Headers({ authorization: `Bearer ${TOKEN}`, origin: ORIGIN });
  const init: RequestInit = { headers };
  if (signal !== undefined) {
    init.signal = signal;
  }
  return new Request(new URL("/turn", ORIGIN), init);
}

function githubStubs() {
  return fakeFetch([
    { url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM },
    { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } },
    { url: "applications/", status: 200, body: { user: { id: 456, login: "host-user" } } },
  ]);
}

interface Outcome {
  line: string;
  json: Record<string, unknown>;
}

function outcomes(spy: { mock: { calls: unknown[][] } }): Outcome[] {
  return spy.mock.calls
    .map((args) => String(args[0]))
    .filter((line) => line.includes('"turn_outcome"'))
    .map((line) => ({ line, json: JSON.parse(line) as Record<string, unknown> }));
}

beforeEach(() => {
  __clearHostCache();
  nowMs = BASE;
  vi.spyOn(Date, "now").mockImplementation(() => nowMs);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("abandoned and failed /turn grants", () => {
  it("an aborted request answers 499 and releases its grant", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    const controller = new AbortController();
    controller.abort();
    const aborted = await handleTurn(browserRequest(cookie, "dev-1", {}, controller.signal), env, fake.fetchImpl);
    expect(aborted.status).toBe(499);
    expect(await aborted.json()).toEqual({ error: "client_closed" });
    expect(fake.calls.filter((url) => url.includes("generate-ice-servers"))).toHaveLength(0);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "released_aborted", uid: 111, accountCount: 0 }),
    ]);
    // The grant was released, so the same caller counts fresh on retry.
    const retry = await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl);
    expect(retry.status).toBe(200);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "released_aborted", accountCount: 0 }),
      expect.objectContaining({ outcome: "granted_counted", uid: 111, accountCount: 1 }),
    ]);
  });

  it("an aborted request mid-flight passes its signal and releases its grant", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "1",
      TURN_DAILY_PER_ACCOUNT_MAX: "1",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const abortingFetch: typeof fetch = async (_input, init) => {
      seenSignal = init?.signal ?? undefined;
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    const aborted = await handleTurn(
      browserRequest(cookie, "dev-1", {}, controller.signal),
      env,
      abortingFetch,
    );
    expect(seenSignal).toBe(controller.signal);
    expect(aborted.status).toBe(499);
    expect(await aborted.json()).toEqual({ error: "client_closed" });
    expect(rooms.grantCalls.filter((call) => call.method === "POST")).toHaveLength(0);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "released_aborted", uid: 111, accountCount: 0 }),
    ]);
    // With caps at 1, retry only succeeds because the aborted grant was released.
    const ok = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const retry = await handleTurn(browserRequest(cookie, "dev-1"), env, ok.fetchImpl);
    expect(retry.status).toBe(200);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "released_aborted", accountCount: 0 }),
      expect.objectContaining({ outcome: "granted_counted", uid: 111, accountCount: 1 }),
    ]);
  });

  it("an upstream response arriving after abort still answers 499 and releases its grant", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "1",
      TURN_DAILY_PER_ACCOUNT_MAX: "1",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    const controller = new AbortController();
    const lateFetch: typeof fetch = async () => {
      controller.abort();
      return new Response(JSON.stringify(UPSTREAM), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const aborted = await handleTurn(
      browserRequest(cookie, "dev-1", {}, controller.signal),
      env,
      lateFetch,
    );
    expect(aborted.status).toBe(499);
    expect(rooms.grantCalls.filter((call) => call.method === "POST")).toHaveLength(0);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "released_aborted", uid: 111, accountCount: 0 }),
    ]);
    const ok = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    expect((await handleTurn(browserRequest(cookie, "dev-1"), env, ok.fetchImpl)).status).toBe(200);
  });

  it("a failed repeat releases nothing: the cap still holds one grant", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const good = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const bad = fakeFetch([{ url: "credentials/generate-ice-servers", status: 500, body: { error: "boom" } }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    expect((await handleTurn(browserRequest(cookie, "dev-1"), env, good.fetchImpl)).status).toBe(200);
    const failed = await handleTurn(browserRequest(cookie, "dev-1"), env, bad.fetchImpl);
    expect(failed.status).toBe(502);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "granted_counted", accountCount: 1 }),
      expect.objectContaining({ outcome: "released_upstream", accountCount: 1 }),
    ]);
    // The repeat's stamp survived: the retry is still a repeat, and a new
    // account still finds room for its own grant.
    expect((await handleTurn(browserRequest(cookie, "dev-1"), env, good.fetchImpl)).status).toBe(200);
    expect((await handleTurn(browserRequest(await sessionCookie(222, "second"), "dev-1"), env, good.fetchImpl)).status)
      .toBe(200);
    expect(outcomes(warn).map((entry) => entry.json["outcome"])).toEqual([
      "granted_counted",
      "released_upstream",
      "granted_repeat",
      "granted_counted",
    ]);
  });

  it("logs an unknown account count when the release counter is unavailable", async () => {
    const rooms = new FakeTurnNamespace(true);
    const daily = new FakeTurnDailyNamespace();
    const env = turnEnv(rooms, {
      idFromName: (name) => daily.idFromName(name),
      get: (id) => {
        void id;
        return {
          fetch: (request) =>
            new URL(request.url).pathname === "/release"
              ? Promise.resolve(new Response("unavailable", { status: 500 }))
              : daily.counter.fetch(request),
        };
      },
    });
    const bad = fakeFetch([{ url: "credentials/generate-ice-servers", status: 500, body: { error: "boom" } }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cookie = await sessionCookie(111, "first");
      const failed = await handleTurn(browserRequest(cookie, "dev-1"), env, bad.fetchImpl);
      expect(failed.status).toBe(502);
      expect(outcomes(warn).map((entry) => entry.json)).toEqual([
        expect.objectContaining({ outcome: "released_upstream", accountCount: null }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the 5 minute repeat rule", () => {
  it("three host requests within 5 minutes count once", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeTurnDailyNamespace(), {
      TURN_DAILY_MAX: "2",
      TURN_DAILY_PER_ACCOUNT_MAX: "1",
    });
    const fake = githubStubs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let index = 0; index < 3; index += 1) {
      expect((await handleTurn(hostRequest(), env, fake.fetchImpl)).status).toBe(200);
    }
    const seen = outcomes(warn).map((entry) => entry.json);
    expect(seen).toEqual([
      expect.objectContaining({ outcome: "granted_counted", uid: 456, via: "host", accountCount: 1 }),
      expect.objectContaining({ outcome: "granted_repeat", uid: 456, via: "host", accountCount: 1 }),
      expect.objectContaining({ outcome: "granted_repeat", uid: 456, via: "host", accountCount: 1 }),
    ]);
    expect(seen.every((entry) => !("deviceId" in entry))).toBe(true);
    // Daily cap is 2: only 1 grant was spent, so one more account succeeds and the next is refused.
    expect((await handleTurn(browserRequest(await sessionCookie(111, "first"), "dev-1"), env, fake.fetchImpl)).status)
      .toBe(200);
    const refused = await handleTurn(
      browserRequest(await sessionCookie(222, "second"), "dev-1"),
      env,
      fake.fetchImpl,
    );
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "daily_limited", resetAt: RESET });
  });

  it("the same caller counts again after 5 minutes", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    expect((await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl)).status).toBe(200);
    nowMs += 300001;
    expect((await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl)).status).toBe(200);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "granted_counted", accountCount: 1 }),
      expect.objectContaining({ outcome: "granted_counted", accountCount: 2 }),
    ]);
  });

  it("two devices of one account count twice", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    expect((await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl)).status).toBe(200);
    expect((await handleTurn(browserRequest(cookie, "dev-2"), env, fake.fetchImpl)).status).toBe(200);
    expect(outcomes(warn).map((entry) => entry.json)).toEqual([
      expect.objectContaining({ outcome: "granted_counted", accountCount: 1, deviceId: "dev-1" }),
      expect.objectContaining({ outcome: "granted_counted", accountCount: 2, deviceId: "dev-2" }),
    ]);
  });
});

describe("turn_outcome log lines", () => {
  const ALL_OUTCOMES = [
    "granted_counted",
    "granted_repeat",
    "released_aborted",
    "released_upstream",
    "refused_daily",
    "refused_per_account",
    "refused_hourly",
    "refused_unavailable",
  ];

  function checkLine(
    entry: Outcome,
    expected: { uid: number; via: string; deviceId?: string; outcome: string },
    forbidden: string[],
  ): void {
    const { line, json } = entry;
    const withDevice = expected.deviceId !== undefined;
    expect(Object.keys(json).sort()).toEqual(
      (
        withDevice
          ? ["accountCount", "at", "deviceId", "event", "outcome", "uid", "via"]
          : ["accountCount", "at", "event", "outcome", "uid", "via"]
      ).sort(),
    );
    expect(json["event"]).toBe("turn_outcome");
    expect(Number.isNaN(Date.parse(String(json["at"])))).toBe(false);
    expect(json["uid"]).toBe(expected.uid);
    expect(json["via"]).toBe(expected.via);
    expect(json["outcome"]).toBe(expected.outcome);
    expect(ALL_OUTCOMES).toContain(json["outcome"]);
    expect(json["accountCount"] === null || typeof json["accountCount"] === "number").toBe(true);
    if (withDevice) {
      expect(json["deviceId"]).toBe(expected.deviceId);
    }
    for (const secret of forbidden) {
      expect(line).not.toContain(secret);
    }
  }

  it("carry the outcome fields and nothing sensitive", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms);
    const fake = githubStubs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    expect(
      (await handleTurn(browserRequest(cookie, "dev-9", { "cf-connecting-ip": TEST_IP }), env, fake.fetchImpl)).status,
    ).toBe(200);
    expect((await handleTurn(hostRequest(), env, fake.fetchImpl)).status).toBe(200);
    const seen = outcomes(warn);
    expect(seen).toHaveLength(2);
    checkLine(seen[0] as Outcome, { uid: 111, via: "browser", deviceId: "dev-9", outcome: "granted_counted" }, [
      TOKEN,
      "cred-secret-xyz",
      "turn-user-abc",
      TEST_IP,
      "first",
      "host-user",
    ]);
    expect(seen[0]?.json["accountCount"]).toBe(1);
    checkLine(seen[1] as Outcome, { uid: 456, via: "host", outcome: "granted_counted" }, [
      TOKEN,
      "cred-secret-xyz",
      "turn-user-abc",
      TEST_IP,
      "first",
      "host-user",
    ]);
    expect(seen[1]?.json["accountCount"]).toBe(1);
    warn.mockRestore();
  });

  it("cover every remaining outcome with the same field and secrecy shape", async () => {
    // granted_repeat: same browser caller within 5 minutes.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms);
      const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const cookie = await sessionCookie(111, "first");
        expect((await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl)).status).toBe(200);
        expect((await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl)).status).toBe(200);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(2);
        checkLine(seen[1] as Outcome, { uid: 111, via: "browser", deviceId: "dev-1", outcome: "granted_repeat" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "first",
        ]);
      } finally {
        warn.mockRestore();
      }
    }
    // released_aborted: counted grant abandoned before the upstream mint.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms);
      const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const cookie = await sessionCookie(111, "first");
        const controller = new AbortController();
        controller.abort();
        const aborted = await handleTurn(browserRequest(cookie, "dev-1", {}, controller.signal), env, fake.fetchImpl);
        expect(aborted.status).toBe(499);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(1);
        checkLine(seen[0] as Outcome, { uid: 111, via: "browser", deviceId: "dev-1", outcome: "released_aborted" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "first",
        ]);
        expect(seen[0]?.json["accountCount"]).toBe(0);
      } finally {
        warn.mockRestore();
      }
    }
    // released_upstream: first counted grant fails at Cloudflare.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms);
      const bad = fakeFetch([{ url: "credentials/generate-ice-servers", status: 500, body: { error: "boom" } }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const cookie = await sessionCookie(111, "first");
        const failed = await handleTurn(browserRequest(cookie, "dev-1"), env, bad.fetchImpl);
        expect(failed.status).toBe(502);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(1);
        checkLine(seen[0] as Outcome, { uid: 111, via: "browser", deviceId: "dev-1", outcome: "released_upstream" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "first",
        ]);
        expect(seen[0]?.json["accountCount"]).toBe(0);
      } finally {
        warn.mockRestore();
      }
    }
    // refused_daily: the service-wide cap is spent by other accounts.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms, new FakeTurnDailyNamespace(), {
        TURN_DAILY_MAX: "2",
        TURN_DAILY_PER_ACCOUNT_MAX: "10",
      });
      const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        expect((await handleTurn(browserRequest(await sessionCookie(111, "first"), "dev-1"), env, fake.fetchImpl)).status)
          .toBe(200);
        expect((await handleTurn(browserRequest(await sessionCookie(222, "second"), "dev-1"), env, fake.fetchImpl)).status)
          .toBe(200);
        const refused = await handleTurn(browserRequest(await sessionCookie(333, "third"), "dev-1"), env, fake.fetchImpl);
        expect(refused.status).toBe(429);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(3);
        checkLine(seen[2] as Outcome, { uid: 333, via: "browser", deviceId: "dev-1", outcome: "refused_daily" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "third",
        ]);
        expect(seen[2]?.json["accountCount"]).toBe(0);
      } finally {
        warn.mockRestore();
      }
    }
    // refused_per_account: one account spends its own cap on distinct devices.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms, new FakeTurnDailyNamespace(), {
        TURN_DAILY_MAX: "100",
        TURN_DAILY_PER_ACCOUNT_MAX: "1",
      });
      const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const cookie = await sessionCookie(111, "first");
        expect((await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl)).status).toBe(200);
        const refused = await handleTurn(browserRequest(cookie, "dev-2"), env, fake.fetchImpl);
        expect(refused.status).toBe(429);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(2);
        checkLine(seen[1] as Outcome, { uid: 111, via: "browser", deviceId: "dev-2", outcome: "refused_per_account" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "first",
        ]);
        expect(seen[1]?.json["accountCount"]).toBe(1);
      } finally {
        warn.mockRestore();
      }
    }
    // refused_hourly: 20 hourly grants spent, so the room refuses the 21st.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms);
      const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const cookie = await sessionCookie(111, "first");
        for (let index = 1; index <= 20; index += 1) {
          expect((await handleTurn(browserRequest(cookie, `dev-${index}`), env, fake.fetchImpl)).status).toBe(200);
        }
        warn.mockClear();
        const refused = await handleTurn(browserRequest(cookie, "dev-21"), env, fake.fetchImpl);
        expect(refused.status).toBe(429);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(1);
        checkLine(seen[0] as Outcome, { uid: 111, via: "browser", deviceId: "dev-21", outcome: "refused_hourly" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "first",
        ]);
        expect(seen[0]?.json["accountCount"]).toBeNull();
      } finally {
        warn.mockRestore();
      }
    }
    // refused_unavailable: no daily binding, so nothing can be counted.
    {
      const rooms = new FakeTurnNamespace(true);
      const env = turnEnv(rooms);
      delete env.TURN_DAILY;
      const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const cookie = await sessionCookie(111, "first");
        const refused = await handleTurn(browserRequest(cookie, "dev-1"), env, fake.fetchImpl);
        expect(refused.status).toBe(503);
        const seen = outcomes(warn);
        expect(seen).toHaveLength(1);
        checkLine(seen[0] as Outcome, { uid: 111, via: "browser", deviceId: "dev-1", outcome: "refused_unavailable" }, [
          TOKEN,
          "cred-secret-xyz",
          "turn-user-abc",
          TEST_IP,
          "first",
        ]);
        expect(seen[0]?.json["accountCount"]).toBeNull();
      } finally {
        warn.mockRestore();
      }
    }
  });
});

describe("per-account cap through /turn", () => {
  it("refuses the 41st distinct counted grant with per_account_limited", async () => {
    const rooms = new FakeTurnNamespace(true);
    const env = turnEnv(rooms, new FakeTurnDailyNamespace(), { TURN_DAILY_PER_ACCOUNT_MAX: "40" });
    const fake = fakeFetch([{ url: "credentials/generate-ice-servers", status: 200, body: UPSTREAM }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cookie = await sessionCookie(111, "first");
    // Batches of 10 an hour apart: the hourly window never holds 20, so the
    // refusal lands on the per-account cap instead of the hourly one.
    for (let batch = 0; batch < 4; batch += 1) {
      for (let index = 1; index <= 10; index += 1) {
        const device = `dev-${batch * 10 + index}`;
        expect((await handleTurn(browserRequest(cookie, device), env, fake.fetchImpl)).status).toBe(200);
      }
      nowMs += 3600001;
    }
    const refused = await handleTurn(browserRequest(cookie, "dev-41"), env, fake.fetchImpl);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "per_account_limited", resetAt: RESET });
    const seen = outcomes(warn).map((entry) => entry.json);
    expect(seen).toHaveLength(41);
    expect(seen[39]).toMatchObject({ outcome: "granted_counted", accountCount: 40 });
    expect(seen[40]).toMatchObject({ outcome: "refused_per_account", accountCount: 40 });
  });
});
