// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  checkAndRecord,
  checkDailyGrant,
  parseDailyLimits,
  parseDailyRecord,
  releaseRecord,
  TURN_DAILY_KEY,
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
