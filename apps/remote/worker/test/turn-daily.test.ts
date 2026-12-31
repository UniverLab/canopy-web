// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  checkAndRecord,
  checkDailyGrant,
  parseDailyLimits,
  parseDailyRecord,
  releaseRecord,
  TURN_CALLER_KEY_PATTERN,
  TURN_DAILY_KEY,
  turnCallerKey,
  TurnDailyCounter,
  type TurnDailyState,
} from "../src/turn-daily.js";
import { resetAtMs, utcDayKey, type TurnDailyLimits } from "../src/room-turn.js";
import { BrokenTurnDailyNamespace, FakeStorage, FakeTurnDailyNamespace } from "./fakes.js";

const DAY_ONE = Date.UTC(2026, 11, 22, 12, 0, 0);
const DAY_TWO = Date.UTC(2026, 11, 23, 0, 0, 1);

const LIMITS: TurnDailyLimits = { totalMax: 10, perAccountMax: 10 };

/** A state whose blockConcurrencyWhile actually serializes, like the runtime does. */
class SerialState implements TurnDailyState {
  readonly storage: FakeStorage;
  private tail: Promise<void> = Promise.resolve();

  constructor(shared?: Map<string, unknown>) {
    this.storage = new FakeStorage(shared);
  }

  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
    const run = this.tail.then(callback);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function checkRequest(
  uid: number,
  limits: TurnDailyLimits = LIMITS,
  nowMs: number = DAY_ONE,
): Request {
  const params = new URLSearchParams({
    uid: String(uid),
    totalMax: String(limits.totalMax),
    perAccountMax: String(limits.perAccountMax),
    now: String(nowMs),
  });
  return new Request(`https://turn-daily/check?${params}`, { method: "POST" });
}

describe("parseDailyLimits", () => {
  it("defaults to 200 total and 40 per account", () => {
    expect(parseDailyLimits(undefined, undefined)).toEqual({ totalMax: 200, perAccountMax: 40 });
    expect(parseDailyLimits(null, null)).toEqual({ totalMax: 200, perAccountMax: 40 });
  });

  it("takes deploy overrides", () => {
    expect(parseDailyLimits("3", "2")).toEqual({ totalMax: 3, perAccountMax: 2 });
  });

  it("falls back on malformed values", () => {
    for (const bad of ["0", "-5", "abc", "", "1.5"]) {
      expect(parseDailyLimits(bad, "2")).toEqual({ totalMax: 200, perAccountMax: 2 });
      expect(parseDailyLimits("3", bad)).toEqual({ totalMax: 3, perAccountMax: 40 });
    }
  });
});

describe("utcDayKey and resetAtMs", () => {
  it("keys by UTC day and resets at the next UTC midnight", () => {
    expect(utcDayKey(DAY_ONE)).toBe("2026-12-22");
    expect(resetAtMs(DAY_ONE)).toBe(Date.UTC(2026, 11, 23));
    expect(utcDayKey(DAY_TWO)).toBe("2026-12-23");
  });
});

describe("parseDailyRecord", () => {
  it("reads a stored record", () => {
    expect(
      parseDailyRecord({ day: "2026-12-22", total: 3, perUid: { "7": 2 }, alertSent: true }),
    ).toEqual({ day: "2026-12-22", total: 3, perUid: { "7": 2 }, alertSent: true });
  });

  it("drops malformed records and counts", () => {
    for (const bad of [null, [], "x", 7, {}, { day: "nope", total: 1, perUid: {} }]) {
      expect(parseDailyRecord(bad)).toBeNull();
    }
    expect(parseDailyRecord({ day: "2026-12-22", total: 2, perUid: { "7": 1, bad: 9, "8": -1 } })).toEqual({
      day: "2026-12-22",
      total: 2,
      perUid: { "7": 1 },
      alertSent: false,
    });
  });
});

describe("checkAndRecord", () => {
  it("grants and counts up", () => {
    const first = checkAndRecord(null, 7, LIMITS, DAY_ONE);
    expect(first.verdict).toEqual({
      limited: false,
      total: 1,
      alertDue: false,
      resetAt: Date.UTC(2026, 11, 23),
    });
    const second = checkAndRecord(first.next, 8, LIMITS, DAY_ONE);
    expect(second.verdict.total).toBe(2);
    expect(second.next.perUid).toEqual({ "7": 1, "8": 1 });
  });

  it("refuses the per-account cap and records nothing", () => {
    const limits: TurnDailyLimits = { totalMax: 100, perAccountMax: 2 };
    let record = checkAndRecord(null, 7, limits, DAY_ONE).next;
    record = checkAndRecord(record, 7, limits, DAY_ONE).next;
    const refused = checkAndRecord(record, 7, limits, DAY_ONE);
    expect(refused.verdict).toEqual({
      limited: true,
      scope: "per_account",
      total: 2,
      alertDue: false,
      resetAt: Date.UTC(2026, 11, 23),
    });
    expect(refused.next).toBe(record);
    // Another account still mints.
    expect(checkAndRecord(record, 8, limits, DAY_ONE).verdict.limited).toBe(false);
  });

  it("refuses the total cap and records nothing", () => {
    const limits: TurnDailyLimits = { totalMax: 2, perAccountMax: 10 };
    let record = checkAndRecord(null, 7, limits, DAY_ONE).next;
    record = checkAndRecord(record, 8, limits, DAY_ONE).next;
    const refused = checkAndRecord(record, 9, limits, DAY_ONE);
    expect(refused.verdict).toMatchObject({ limited: true, scope: "daily", total: 2 });
    expect(refused.next).toBe(record);
  });

  it("resets on a new UTC day", () => {
    const limits: TurnDailyLimits = { totalMax: 2, perAccountMax: 1 };
    const full = checkAndRecord(null, 7, limits, DAY_ONE).next;
    expect(checkAndRecord(full, 7, limits, DAY_ONE).verdict.limited).toBe(true);
    const rolled = checkAndRecord(full, 7, limits, DAY_TWO);
    expect(rolled.verdict).toMatchObject({ limited: false, total: 1 });
    expect(rolled.next.day).toBe("2026-12-23");
    expect(rolled.next.alertSent).toBe(false);
  });

  it("owes the alert exactly once, at 80% of the global cap", () => {
    const limits: TurnDailyLimits = { totalMax: 10, perAccountMax: 10 };
    let record = null;
    for (let uid = 1; uid <= 7; uid += 1) {
      const decided = checkAndRecord(record, uid, limits, DAY_ONE);
      expect(decided.verdict).toMatchObject({ limited: false, alertDue: false });
      record = decided.next;
    }
    const eighth = checkAndRecord(record, 8, limits, DAY_ONE);
    expect(eighth.verdict).toMatchObject({ limited: false, total: 8, alertDue: true });
    const ninth = checkAndRecord(eighth.next, 9, limits, DAY_ONE);
    expect(ninth.verdict).toMatchObject({ limited: false, alertDue: false });
    const tenth = checkAndRecord(ninth.next, 10, limits, DAY_ONE);
    expect(tenth.verdict).toMatchObject({ limited: false, alertDue: false });
  });
});

describe("TurnDailyCounter", () => {
  it("counts N concurrent grants exactly", async () => {
    const state = new SerialState();
    const counter = new TurnDailyCounter(state);
    const limits: TurnDailyLimits = { totalMax: 200, perAccountMax: 200 };
    const verdicts = await Promise.all(
      Array.from({ length: 200 }, (_, index) =>
        counter.fetch(checkRequest(index + 1, limits)).then((response) => response.json()),
      ),
    );
    const totals = verdicts.map((verdict) => (verdict as { total: number }).total).sort((a, b) => a - b);
    expect(totals).toEqual(Array.from({ length: 200 }, (_, index) => index + 1));
    expect(verdicts.filter((verdict) => (verdict as { alertDue: boolean }).alertDue)).toHaveLength(1);
    const over = await (await counter.fetch(checkRequest(201, limits))).json();
    expect(over).toMatchObject({ limited: true, scope: "daily", total: 200 });
  });

  it("caps N concurrent grants from one account exactly", async () => {
    const state = new SerialState();
    const counter = new TurnDailyCounter(state);
    const limits: TurnDailyLimits = { totalMax: 1000, perAccountMax: 40 };
    const verdicts = await Promise.all(
      Array.from({ length: 50 }, () =>
        counter.fetch(checkRequest(7, limits)).then((response) => response.json()),
      ),
    );
    const granted = verdicts.filter((verdict) => (verdict as { limited: boolean }).limited === false);
    const refused = verdicts.filter(
      (verdict) =>
        (verdict as { limited: boolean }).limited === true &&
        (verdict as { scope: string }).scope === "per_account",
    );
    expect(granted).toHaveLength(40);
    expect(refused).toHaveLength(10);
  });

  it("fires the 80% alert once per day, even over a fresh instance", async () => {
    const shared = new Map<string, unknown>();
    const limits: TurnDailyLimits = { totalMax: 10, perAccountMax: 10 };
    const first = new TurnDailyCounter(new SerialState(shared));
    for (let uid = 1; uid <= 8; uid += 1) {
      const verdict = (await (await first.fetch(checkRequest(uid, limits))).json()) as {
        alertDue: boolean;
      };
      expect(verdict.alertDue).toBe(uid === 8);
    }
    const second = new TurnDailyCounter(new SerialState(shared));
    const ninth = (await (await second.fetch(checkRequest(9, limits))).json()) as {
      alertDue: boolean;
    };
    expect(ninth.alertDue).toBe(false);
  });

  it("answers 400 without a uid", async () => {
    const counter = new TurnDailyCounter(new SerialState());
    const response = await counter.fetch(
      new Request("https://turn-daily/check?totalMax=10&perAccountMax=10", { method: "POST" }),
    );
    expect(response.status).toBe(400);
  });

  it("fails closed when the counts cannot be read", async () => {
    const counter = new TurnDailyCounter({
      storage: {
        get: (): Promise<Map<string, unknown>> => Promise.reject(new Error("storage down")),
        put: (): Promise<void> => Promise.resolve(),
      },
      blockConcurrencyWhile: <T>(callback: () => Promise<T>): Promise<T> => callback(),
    });
    const response = await counter.fetch(checkRequest(7));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("fails closed when the stored record is corrupt", async () => {
    const shared = new Map<string, unknown>([[TURN_DAILY_KEY, { day: "2026-12-22", total: "bad", perUid: {} }]]);
    const counter = new TurnDailyCounter(new SerialState(shared));
    const response = await counter.fetch(checkRequest(7));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });
});

describe("releaseRecord", () => {
  it("decrements total and perUid, deletes empty uids, and restores alertSent", () => {
    const record = { day: "2026-12-22", total: 8, perUid: { "7": 1, "8": 2 }, alertSent: true };
    expect(releaseRecord(record, 7, "2026-12-22", true)).toEqual({
      day: "2026-12-22",
      total: 7,
      perUid: { "8": 2 },
      alertSent: false,
    });
    expect(releaseRecord(record, 8, "2026-12-22", false)).toEqual({
      day: "2026-12-22",
      total: 7,
      perUid: { "7": 1, "8": 1 },
      alertSent: true,
    });
    expect(releaseRecord(record, 999, "2026-12-22", true)).toBeNull();
    expect(releaseRecord(record, 7, "2026-12-23", true)).toBeNull();
  });
});

describe("turnCallerKey", () => {
  it("names a browser with its device and a host without one", () => {
    expect(turnCallerKey(7, "browser", "dev-1")).toBe("7:browser:dev-1");
    expect(turnCallerKey(7, "browser", "")).toBe("7:browser:");
    expect(turnCallerKey(7, "host", "dev-1")).toBe("7:host:");
  });

  it("matches the stored-key pattern", () => {
    for (const key of ["7:browser:dev-1", "7:browser:", "7:host:"]) {
      expect(TURN_CALLER_KEY_PATTERN.test(key)).toBe(true);
    }
    for (const key of ["0:browser:", "7:owner:dev", "7:browser:dev!", "nope"]) {
      expect(TURN_CALLER_KEY_PATTERN.test(key)).toBe(false);
    }
  });
});

describe("parseDailyRecord with lastCounted", () => {
  it("keeps valid caller stamps", () => {
    expect(
      parseDailyRecord({
        day: "2026-12-22",
        total: 1,
        perUid: { "7": 1 },
        lastCounted: { "7:browser:dev-1": DAY_ONE },
      }),
    ).toEqual({
      day: "2026-12-22",
      total: 1,
      perUid: { "7": 1 },
      alertSent: false,
      lastCounted: { "7:browser:dev-1": DAY_ONE },
    });
  });

  it("drops malformed stamps and omits the map when it ends up empty", () => {
    expect(
      parseDailyRecord({
        day: "2026-12-22",
        total: 1,
        perUid: { "7": 1 },
        lastCounted: { nope: 1, "7:browser:dev-1": -3, "7:host:": "soon" },
      }),
    ).toEqual({ day: "2026-12-22", total: 1, perUid: { "7": 1 }, alertSent: false });
  });
});

describe("checkAndRecord with a caller key", () => {
  const KEY = "7:browser:dev-1";
  const resetAt = Date.UTC(2026, 11, 23);

  it("grants the first request counted, then repeats it free within 5 minutes", () => {
    const granted = checkAndRecord(null, 7, LIMITS, DAY_ONE, KEY);
    expect(granted.verdict).toEqual({
      limited: false,
      total: 1,
      alertDue: false,
      resetAt,
      counted: true,
      accountCount: 1,
    });
    expect(granted.next.lastCounted).toEqual({ [KEY]: DAY_ONE });
    const repeat = checkAndRecord(granted.next, 7, LIMITS, DAY_ONE + 60000, KEY);
    expect(repeat.verdict).toEqual({
      limited: false,
      total: 1,
      alertDue: false,
      resetAt,
      counted: false,
      accountCount: 1,
    });
    expect(repeat.next.total).toBe(1);
    expect(repeat.next.perUid).toEqual({ "7": 1 });
    expect(repeat.next.lastCounted).toEqual({ [KEY]: DAY_ONE });
  });

  it("checks the repeat before the caps: at the cap a repeat still mints free", () => {
    const limits: TurnDailyLimits = { totalMax: 100, perAccountMax: 1 };
    const granted = checkAndRecord(null, 7, limits, DAY_ONE, KEY);
    expect(granted.verdict).toMatchObject({ limited: false, counted: true, accountCount: 1 });
    const repeat = checkAndRecord(granted.next, 7, limits, DAY_ONE + 1000, KEY);
    expect(repeat.verdict).toMatchObject({ limited: false, counted: false, accountCount: 1 });
    // A new caller is refused: the cap still holds.
    const refused = checkAndRecord(granted.next, 7, limits, DAY_ONE + 1000, "7:browser:dev-2");
    expect(refused.verdict).toMatchObject({ limited: true, scope: "per_account", accountCount: 1 });
    expect(refused.next.total).toBe(1);
  });

  it("counts the same caller again after 5 minutes, carrying the old stamp", () => {
    const granted = checkAndRecord(null, 7, LIMITS, DAY_ONE, KEY);
    const again = checkAndRecord(granted.next, 7, LIMITS, DAY_ONE + 300000, KEY);
    expect(again.verdict).toEqual({
      limited: false,
      total: 2,
      alertDue: false,
      resetAt,
      counted: true,
      accountCount: 2,
      prevLastCounted: DAY_ONE,
    });
    expect(again.next.lastCounted).toEqual({ [KEY]: DAY_ONE + 300000 });
  });

  it("counts a different device of the same account again", () => {
    const granted = checkAndRecord(null, 7, LIMITS, DAY_ONE, KEY);
    const other = checkAndRecord(granted.next, 7, LIMITS, DAY_ONE + 1000, "7:browser:dev-2");
    expect(other.verdict).toMatchObject({ limited: false, counted: true, accountCount: 2, total: 2 });
    // And a different account's same device counts on its own.
    const stranger = checkAndRecord(other.next, 8, LIMITS, DAY_ONE + 1000, "8:browser:dev-1");
    expect(stranger.verdict).toMatchObject({ limited: false, counted: true, accountCount: 1, total: 3 });
  });

  it("refuses the per-account cap at 40 with the account count", () => {
    const limits: TurnDailyLimits = { totalMax: 1000, perAccountMax: 40 };
    let record = null;
    for (let index = 1; index <= 40; index += 1) {
      const decided = checkAndRecord(record, 7, limits, DAY_ONE, `7:browser:dev-${index}`);
      expect(decided.verdict).toMatchObject({ limited: false, counted: true, accountCount: index });
      record = decided.next;
    }
    expect(record?.total).toBe(40);
    const refused = checkAndRecord(record, 7, limits, DAY_ONE, "7:browser:dev-41");
    expect(refused.verdict).toEqual({
      limited: true,
      scope: "per_account",
      total: 40,
      alertDue: false,
      resetAt,
      accountCount: 40,
    });
    expect(refused.next.total).toBe(40);
  });
});

describe("releaseRecord with a caller key", () => {
  const KEY = "7:browser:dev-1";

  it("restores the previous stamp on a matching reservation and omits the empty map", () => {
    const stored = {
      day: "2026-12-22",
      total: 1,
      perUid: { "7": 1 },
      alertSent: false,
      lastCounted: { [KEY]: DAY_ONE },
    };
    expect(releaseRecord(stored, 7, "2026-12-22", false, KEY, undefined, DAY_ONE)).toEqual({
      day: "2026-12-22",
      total: 0,
      perUid: {},
      alertSent: false,
    });
  });

  it("restores an older stamp instead of dropping the key", () => {
    const stored = {
      day: "2026-12-22",
      total: 2,
      perUid: { "7": 2 },
      alertSent: false,
      lastCounted: { [KEY]: DAY_ONE + 300000, "7:browser:dev-2": DAY_ONE },
    };
    expect(releaseRecord(stored, 7, "2026-12-22", false, KEY, DAY_ONE, DAY_ONE + 300000)).toEqual({
      day: "2026-12-22",
      total: 1,
      perUid: { "7": 1 },
      alertSent: false,
      lastCounted: { [KEY]: DAY_ONE, "7:browser:dev-2": DAY_ONE },
    });
  });

  it("keeps a newer stamp when the reservation does not match", () => {
    const stored = {
      day: "2026-12-22",
      total: 2,
      perUid: { "7": 2 },
      alertSent: false,
      lastCounted: { [KEY]: DAY_ONE + 600000 },
    };
    const released = releaseRecord(stored, 7, "2026-12-22", false, KEY, undefined, DAY_ONE);
    expect(released?.total).toBe(1);
    expect(released?.perUid).toEqual({ "7": 1 });
    expect(released?.lastCounted).toEqual({ [KEY]: DAY_ONE + 600000 });
  });
});

describe("TurnDailyCounter with caller keys", () => {
  const KEY = "7:browser:dev-1";

  function keyedRequest(path: string, params: Record<string, string>): Request {
    return new Request(`https://turn-daily/${path}?${new URLSearchParams(params)}`, { method: "POST" });
  }

  it("answers 400 for a malformed caller on /check", async () => {
    const counter = new TurnDailyCounter(new SerialState());
    const response = await counter.fetch(
      keyedRequest("check", {
        uid: "7",
        totalMax: "10",
        perAccountMax: "10",
        now: String(DAY_ONE),
        caller: "not-a-key",
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_caller" });
  });

  it("repeats free through the fetch protocol and releases with the account count", async () => {
    const counter = new TurnDailyCounter(new SerialState());
    const check = { uid: "7", totalMax: "10", perAccountMax: "10", now: String(DAY_ONE), caller: KEY };
    const first = (await (await counter.fetch(keyedRequest("check", check))).json()) as Record<string, unknown>;
    expect(first).toMatchObject({ limited: false, counted: true, accountCount: 1, total: 1 });
    const repeat = (await (await counter.fetch(keyedRequest("check", check))).json()) as Record<string, unknown>;
    expect(repeat).toMatchObject({ limited: false, counted: false, accountCount: 1, total: 1 });
    const released = (await (
      await counter.fetch(
        keyedRequest("release", {
          uid: "7",
          day: "2026-12-22",
          alertWasDue: "0",
          caller: KEY,
          reservedAt: String(DAY_ONE),
        }),
      )
    ).json()) as Record<string, unknown>;
    expect(released).toEqual({ ok: true, accountCount: 0 });
  });

  it("answers 400 for a malformed caller on /release", async () => {
    const counter = new TurnDailyCounter(new SerialState());
    const response = await counter.fetch(
      keyedRequest("release", { uid: "7", day: "2026-12-22", caller: "bad" }),
    );
    expect(response.status).toBe(400);
  });
});

describe("checkDailyGrant", () => {
  it("grants through the fetch protocol and names the singleton", async () => {
    const daily = new FakeTurnDailyNamespace();
    const check = await checkDailyGrant(daily, 7, LIMITS, DAY_ONE);
    expect(check).toMatchObject({ limited: false, total: 1, alertDue: false });
    expect(daily.names).toEqual(["turn-daily"]);
  });

  it("fails closed on a sick counter", async () => {
    const check = await checkDailyGrant(new BrokenTurnDailyNamespace(), 7, LIMITS, DAY_ONE);
    expect(check).toEqual({
      limited: true,
      scope: "daily",
      total: null,
      alertDue: false,
      resetAt: Date.UTC(2026, 11, 23),
      unavailable: true,
    });
  });
});
