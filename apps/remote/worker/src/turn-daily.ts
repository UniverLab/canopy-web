// SPDX-License-Identifier: Apache-2.0
/**
 * The service-wide daily TURN budget: at most a configured number of
 * credentials per UTC day in total, and at most a configured number per
 * account. One singleton Durable Object (`turn-daily`) holds the counts,
 * so concurrent requests share them exactly and restarts keep them. A
 * plain KV namespace cannot do this: KV reads are eventually consistent,
 * while the object serializes every check-and-record through
 * blockConcurrencyWhile, so N concurrent mints record exactly N.
 */
import { applySecurityHeaders } from "./protocol.js";
import {
  resetAtMs,
  TURN_DAILY_MAX,
  TURN_DAILY_PER_ACCOUNT_MAX,
  utcDayKey,
  type TurnDailyLimits,
} from "./room-turn.js";

/** The singleton object's storage, narrowed to the calls the counter makes. */
export interface TurnDailyState {
  storage: {
    get(keys: string[]): Promise<Map<string, unknown>>;
    put(entries: Record<string, unknown>): Promise<void>;
  };
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

/** The stub surface the TURN route uses: one named singleton instance. */
export interface TurnDailyNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): TurnDailyStub;
}

/** One named daily-counter instance, narrowed to the call the route makes. */
export interface TurnDailyStub {
  fetch(request: Request): Promise<Response>;
}

/** The singleton instance name the route addresses. */
export const TURN_DAILY_NAME = "turn-daily";

/** The storage key holding the day's counts. */
export const TURN_DAILY_KEY = "turnDaily";

/** One day's counts: the UTC day key, the total, each uid's share, and whether the 80% alert already fired. */
export interface TurnDailyRecord {
  day: string;
  total: number;
  perUid: Record<string, number>;
  alertSent: boolean;
}

/** What one check-and-record answers: granted with the running total, or which cap refused and when it resets. */
export type TurnDailyVerdict =
  | { limited: false; total: number; alertDue: boolean; resetAt: number }
  | { limited: true; scope: "daily" | "per_account"; total: number; alertDue: false; resetAt: number };

/** What the route acts on: a verdict from the counter, or a fail-closed refusal when it cannot be read. */
export type TurnDailyCheck =
  | { limited: false; total: number; alertDue: boolean; resetAt: number; unavailable: false }
  | {
      limited: true;
      scope: "daily" | "per_account";
      total: number | null;
      alertDue: false;
      resetAt: number;
      unavailable: boolean;
    };

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/** A positive-integer limit from deploy configuration, or its default when absent or malformed. */
export function parseDailyLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Both daily limits from deploy configuration, defaulting to the documented caps. */
export function parseDailyLimits(totalMax: unknown, perAccountMax: unknown): TurnDailyLimits {
  return {
    totalMax: parseDailyLimit(totalMax, TURN_DAILY_MAX),
    perAccountMax: parseDailyLimit(perAccountMax, TURN_DAILY_PER_ACCOUNT_MAX),
  };
}

/** The stored record, or null when nothing usable was stored. Malformed days and counts are dropped, valid ones kept. */
export function parseDailyRecord(value: unknown): TurnDailyRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record["day"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record["day"])) {
    return null;
  }
  if (typeof record["total"] !== "number" || !Number.isInteger(record["total"]) || record["total"] < 0) {
    return null;
  }
  if (typeof record["perUid"] !== "object" || record["perUid"] === null || Array.isArray(record["perUid"])) {
    return null;
  }
  const perUid: Record<string, number> = {};
  for (const [key, count] of Object.entries(record["perUid"] as Record<string, unknown>)) {
    if (!/^[1-9][0-9]*$/.test(key) || typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      continue;
    }
    perUid[key] = count;
  }
  return {
    day: record["day"],
    total: record["total"],
    perUid,
    alertSent: record["alertSent"] === true,
  };
}

/** A fresh record for `day`: nothing issued, no alert sent. */
function freshRecord(day: string): TurnDailyRecord {
  return { day, total: 0, perUid: {}, alertSent: false };
}

/**
 * Check `uid` against today's counts and record one issue when allowed.
 * A new UTC day resets the counts. A refusal records nothing — a refused
 * request counts against nothing — and the record to persist comes back
 * alongside the verdict so the caller writes exactly what was decided.
 */
export function checkAndRecord(
  stored: TurnDailyRecord | null,
  uid: number,
  limits: TurnDailyLimits,
  nowMs: number,
): { verdict: TurnDailyVerdict; next: TurnDailyRecord } {
  const day = utcDayKey(nowMs);
  const resetAt = resetAtMs(nowMs);
  const current = stored !== null && stored.day === day ? stored : freshRecord(day);
  if (current.total >= limits.totalMax) {
    return {
      verdict: { limited: true, scope: "daily", total: current.total, alertDue: false, resetAt },
      next: current,
    };
  }
  if ((current.perUid[String(uid)] ?? 0) >= limits.perAccountMax) {
    return {
      verdict: { limited: true, scope: "per_account", total: current.total, alertDue: false, resetAt },
      next: current,
    };
  }
  const next: TurnDailyRecord = {
    day: current.day,
    total: current.total + 1,
    perUid: { ...current.perUid, [String(uid)]: (current.perUid[String(uid)] ?? 0) + 1 },
    alertSent: current.alertSent,
  };
  const threshold = Math.floor((limits.totalMax * 4 + 4) / 5);
  const alertDue = !next.alertSent && next.total >= threshold;
  if (alertDue) {
    next.alertSent = true;
  }
  return { verdict: { limited: false, total: next.total, alertDue, resetAt }, next };
}

/**
 * Release one previously reserved slot after an upstream TURN mint failed,
 * so unissued credentials neither consume daily quota nor swallow the 80%
 * alert for the rest of the day.
 */
export function releaseRecord(
  stored: TurnDailyRecord | null,
  uid: number,
  day: string,
  alertWasDue: boolean,
): TurnDailyRecord | null {
  if (stored === null || stored.day !== day) {
    return null;
  }
  const key = String(uid);
  const currentUid = stored.perUid[key] ?? 0;
  if (currentUid <= 0) {
    return null;
  }
  const perUid = { ...stored.perUid };
  if (currentUid > 1) {
    perUid[key] = currentUid - 1;
  } else {
    delete perUid[key];
  }
  return {
    day: stored.day,
    total: stored.total > 0 ? stored.total - 1 : 0,
    perUid,
    alertSent: alertWasDue ? false : stored.alertSent,
  };
}

/** A positive-integer uid, or null when missing or malformed. Fail closed: no probe without an identity records. */
function parseUid(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) {
    return null;
  }
  const uid = Number(value);
  return Number.isSafeInteger(uid) ? uid : null;
}

/**
 * The singleton daily counter. `POST /check?uid=&totalMax=&perAccountMax=&now=`
 * answers one verdict: granted (and recorded), refused by either cap, or 500
 * when the counts cannot be read — the route then issues nothing. Limits
 * ride the query because they are deploy configuration the route owns; the
 * object itself stays env-free.
 */
export class TurnDailyCounter {
  constructor(private readonly state: TurnDailyState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST") {
      return json({ error: "not_found" }, 404);
    }
    if (url.pathname === "/release") {
      return this.handleRelease(url);
    }
    if (url.pathname !== "/check") {
      return json({ error: "not_found" }, 404);
    }
    const uid = parseUid(url.searchParams.get("uid"));
    if (uid === null) {
      return json({ error: "bad_uid" }, 400);
    }
    const limits = parseDailyLimits(url.searchParams.get("totalMax"), url.searchParams.get("perAccountMax"));
    const rawNow = Number(url.searchParams.get("now"));
    const nowMs = Number.isFinite(rawNow) && rawNow > 0 ? rawNow : Date.now();
    try {
      const verdict = await this.state.blockConcurrencyWhile(async () => {
        const stored = await this.state.storage.get([TURN_DAILY_KEY]);
        const raw = stored.get(TURN_DAILY_KEY);
        const parsed = parseDailyRecord(raw);
        if (raw !== undefined && parsed === null) {
          throw new Error("corrupt_daily_record");
        }
        const { verdict: decided, next } = checkAndRecord(
          parsed,
          uid,
          limits,
          nowMs,
        );
        // A refusal records nothing; a grant persists the decided counts.
        if (!decided.limited) {
          await this.state.storage.put({ [TURN_DAILY_KEY]: next });
        }
        return decided;
      });
      return json(verdict, 200);
    } catch {
      return json({ error: "unavailable" }, 500);
    }
  }

  private async handleRelease(url: URL): Promise<Response> {
    const uid = parseUid(url.searchParams.get("uid"));
    const day = url.searchParams.get("day");
    if (uid === null || day === null || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return json({ error: "bad_request" }, 400);
    }
    const alertWasDue = url.searchParams.get("alertWasDue") === "1";
    try {
      await this.state.blockConcurrencyWhile(async () => {
        const stored = await this.state.storage.get([TURN_DAILY_KEY]);
        const raw = stored.get(TURN_DAILY_KEY);
        const parsed = parseDailyRecord(raw);
        if (raw !== undefined && parsed === null) {
          throw new Error("corrupt_daily_record");
        }
        const next = releaseRecord(
          parsed,
          uid,
          day,
          alertWasDue,
        );
        if (next !== null) {
          await this.state.storage.put({ [TURN_DAILY_KEY]: next });
        }
      });
      return json({ ok: true }, 200);
    } catch {
      return json({ error: "unavailable" }, 500);
    }
  }
}

/** Where the route addresses one check-and-record. */
function checkRequest(uid: number, limits: TurnDailyLimits, nowMs: number): Request {
  const params = new URLSearchParams({
    uid: String(uid),
    totalMax: String(limits.totalMax),
    perAccountMax: String(limits.perAccountMax),
    now: String(nowMs),
  });
  return new Request(`https://turn-daily/check?${params}`, { method: "POST" });
}

/**
 * Best-effort refund when an upstream TURN mint fails after reserving a
 * daily slot: never throws so the route still answers 502 cleanly.
 */
export async function releaseDailyGrant(
  namespace: TurnDailyNamespace,
  uid: number,
  day: string,
  alertWasDue: boolean,
): Promise<void> {
  try {
    const params = new URLSearchParams({
      uid: String(uid),
      day,
      alertWasDue: alertWasDue ? "1" : "0",
    });
    await namespace
      .get(namespace.idFromName(TURN_DAILY_NAME))
      .fetch(new Request(`https://turn-daily/release?${params}`, { method: "POST" }));
  } catch {
    // Best effort: the upstream mint already failed with 502.
  }
}

/**
 * One atomic check-and-record against the singleton. Never throws and
 * never grants on doubt: a sick counter, a non-2xx answer, or a malformed
 * verdict comes back as a fail-closed refusal naming the global cap, and
 * the route answers without minting. A refusal from the counter itself
 * carries `unavailable: false` and records nothing.
 */
export async function checkDailyGrant(
  namespace: TurnDailyNamespace,
  uid: number,
  limits: TurnDailyLimits,
  nowMs: number,
): Promise<TurnDailyCheck> {
  // Fail closed: a sick counter, a non-2xx answer, or a malformed verdict
  // names the global cap, and the route answers without minting.
  const closed: TurnDailyCheck = {
    limited: true,
    scope: "daily",
    total: null,
    alertDue: false,
    resetAt: resetAtMs(nowMs),
    unavailable: true,
  };
  try {
    const response = await namespace.get(namespace.idFromName(TURN_DAILY_NAME)).fetch(
      checkRequest(uid, limits, nowMs),
    );
    if (!response.ok) {
      return closed;
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      return closed;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return closed;
    }
    const verdict = parsed as Record<string, unknown>;
    const resetAt = verdict["resetAt"];
    if (verdict["limited"] === false) {
      if (typeof verdict["total"] !== "number" || !Number.isInteger(verdict["total"])) {
        return closed;
      }
      return {
        limited: false,
        total: verdict["total"],
        alertDue: verdict["alertDue"] === true,
        resetAt: typeof resetAt === "number" && Number.isFinite(resetAt) ? resetAt : resetAtMs(nowMs),
        unavailable: false,
      };
    }
    if (verdict["limited"] === true && (verdict["scope"] === "daily" || verdict["scope"] === "per_account")) {
      return {
        limited: true,
        scope: verdict["scope"],
        total: typeof verdict["total"] === "number" ? verdict["total"] : null,
        alertDue: false,
        resetAt: typeof resetAt === "number" && Number.isFinite(resetAt) ? resetAt : resetAtMs(nowMs),
        unavailable: false,
      };
    }
    return closed;
  } catch {
    return closed;
  }
}
