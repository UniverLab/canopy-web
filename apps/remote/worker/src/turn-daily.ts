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
  TURN_REPEAT_WINDOW_MS,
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

/** How the route names a caller for the 5 minute repeat rule: uid, host or browser, and the browser's device id. */
export type TurnCallerVia = "host" | "browser";

/** A caller key is a uid, a via, and (browsers only) a device id. */
export const TURN_CALLER_KEY_PATTERN = /^[1-9][0-9]*:(host|browser):[A-Za-z0-9_-]{0,64}$/;

/** Name one caller for the repeat rule: browsers carry their device id, hosts carry none. */
export function turnCallerKey(uid: number, via: TurnCallerVia, device: string): string {
  return `${uid}:${via}:${via === "browser" ? device : ""}`;
}

/** One day's counts: the UTC day key, the total, each uid's share, whether the 80% alert already fired, and each caller's last counted grant for the 5 minute repeat rule. Credentials are never stored here — only the caller key and its timestamp. */
export interface TurnDailyRecord {
  day: string;
  total: number;
  perUid: Record<string, number>;
  alertSent: boolean;
  lastCounted?: Record<string, number>;
}

/** What one check-and-record answers: granted with the running total, or which cap refused and when it resets. */
export type TurnDailyVerdict =
  | {
      limited: false;
      total: number;
      alertDue: boolean;
      resetAt: number;
      counted?: boolean;
      accountCount?: number;
      prevLastCounted?: number;
    }
  | {
      limited: true;
      scope: "daily" | "per_account";
      total: number;
      alertDue: false;
      resetAt: number;
      accountCount?: number;
    };

/** What the route acts on: a verdict from the counter, or a fail-closed refusal when it cannot be read. */
export type TurnDailyCheck =
  | {
      limited: false;
      total: number;
      alertDue: boolean;
      resetAt: number;
      unavailable: false;
      counted?: boolean;
      accountCount?: number;
      prevLastCounted?: number;
    }
  | {
      limited: true;
      scope: "daily" | "per_account";
      total: number | null;
      alertDue: false;
      resetAt: number;
      unavailable: boolean;
      accountCount?: number;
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
  const rawLast = record["lastCounted"];
  let lastCounted: Record<string, number> | undefined;
  if (typeof rawLast === "object" && rawLast !== null && !Array.isArray(rawLast)) {
    const kept: Record<string, number> = {};
    for (const [key, stamp] of Object.entries(rawLast as Record<string, unknown>)) {
      if (
        !TURN_CALLER_KEY_PATTERN.test(key) ||
        typeof stamp !== "number" ||
        !Number.isInteger(stamp) ||
        stamp < 0
      ) {
        continue;
      }
      kept[key] = stamp;
    }
    if (Object.keys(kept).length > 0) {
      lastCounted = kept;
    }
  }
  return {
    day: record["day"],
    total: record["total"],
    perUid,
    alertSent: record["alertSent"] === true,
    ...(lastCounted === undefined ? {} : { lastCounted }),
  };
}

/** A fresh record for `day`: nothing issued, no alert sent. */
function freshRecord(day: string): TurnDailyRecord {
  return { day, total: 0, perUid: {}, alertSent: false };
}

/**
 * Drop every last-counted stamp older than the repeat window, and the empty
 * map itself. Pure: callers pass the pruned map on, never the input.
 */
function pruneLastCounted(record: TurnDailyRecord, nowMs: number): TurnDailyRecord {
  if (record.lastCounted === undefined) {
    return record;
  }
  const kept: Record<string, number> = {};
  for (const [key, stamp] of Object.entries(record.lastCounted)) {
    if (nowMs - stamp < TURN_REPEAT_WINDOW_MS) {
      kept[key] = stamp;
    }
  }
  if (Object.keys(kept).length === Object.keys(record.lastCounted).length) {
    return record;
  }
  if (Object.keys(kept).length === 0) {
    return { day: record.day, total: record.total, perUid: record.perUid, alertSent: record.alertSent };
  }
  return { ...record, lastCounted: kept };
}

/**
 * Check `uid` against today's counts and record one issue when allowed.
 * A new UTC day resets the counts. A refusal records nothing — a refused
 * request counts against nothing — and the record to persist comes back
 * alongside the verdict so the caller writes exactly what was decided.
 * With a caller key, a repeat within the window is granted but not counted:
 * fresh credentials, same totals. Without one the legacy path runs, so old
 * callers keep their exact verdicts.
 */
export function checkAndRecord(
  stored: TurnDailyRecord | null,
  uid: number,
  limits: TurnDailyLimits,
  nowMs: number,
  callerKey?: string,
): { verdict: TurnDailyVerdict; next: TurnDailyRecord } {
  const day = utcDayKey(nowMs);
  const resetAt = resetAtMs(nowMs);
  const keyed = callerKey !== undefined && TURN_CALLER_KEY_PATTERN.test(callerKey);
  if (!keyed) {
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
  const key = callerKey as string;
  const raw = stored !== null && stored.day === day ? stored : freshRecord(day);
  const prevLast = raw.lastCounted?.[key];
  const current = pruneLastCounted(raw, nowMs);
  const accountCount = current.perUid[String(uid)] ?? 0;
  if (prevLast !== undefined && nowMs - prevLast < TURN_REPEAT_WINDOW_MS) {
    return {
      verdict: {
        limited: false,
        total: current.total,
        alertDue: false,
        resetAt,
        counted: false,
        accountCount,
      },
      next: current,
    };
  }
  if (current.total >= limits.totalMax) {
    return {
      verdict: { limited: true, scope: "daily", total: current.total, alertDue: false, resetAt, accountCount },
      next: current,
    };
  }
  if (accountCount >= limits.perAccountMax) {
    return {
      verdict: {
        limited: true,
        scope: "per_account",
        total: current.total,
        alertDue: false,
        resetAt,
        accountCount,
      },
      next: current,
    };
  }
  const next: TurnDailyRecord = {
    day: current.day,
    total: current.total + 1,
    perUid: { ...current.perUid, [String(uid)]: accountCount + 1 },
    alertSent: current.alertSent,
    lastCounted: { ...current.lastCounted, [key]: nowMs },
  };
  const threshold = Math.floor((limits.totalMax * 4 + 4) / 5);
  const alertDue = !next.alertSent && next.total >= threshold;
  if (alertDue) {
    next.alertSent = true;
  }
  return {
    verdict: {
      limited: false,
      total: next.total,
      alertDue,
      resetAt,
      counted: true,
      accountCount: accountCount + 1,
      ...(prevLast === undefined ? {} : { prevLastCounted: prevLast }),
    },
    next,
  };
}

/**
 * Release one previously reserved slot after an upstream TURN mint failed
 * or the caller left, so unissued credentials neither consume daily quota
 * nor swallow the 80% alert for the rest of the day. With a caller key the
 * key's stamp is restored to `prevLast` (or dropped when it was fresh) —
 * but only when it still holds `reservedAt`, so a newer grant's stamp is
 * never clobbered; without a reservation the stamp is always restored.
 * The map itself is omitted when it ends up empty, like the parser.
 */
export function releaseRecord(
  stored: TurnDailyRecord | null,
  uid: number,
  day: string,
  alertWasDue: boolean,
  callerKey?: string,
  prevLast?: number,
  reservedAt?: number,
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
  let lastCounted = stored.lastCounted;
  if (callerKey !== undefined && TURN_CALLER_KEY_PATTERN.test(callerKey)) {
    const stamped = stored.lastCounted?.[callerKey];
    if (reservedAt === undefined || stamped === reservedAt) {
      const kept: Record<string, number> = { ...stored.lastCounted };
      if (prevLast === undefined) {
        delete kept[callerKey];
      } else {
        kept[callerKey] = prevLast;
      }
      lastCounted = Object.keys(kept).length > 0 ? kept : undefined;
    }
  }
  return {
    day: stored.day,
    total: stored.total > 0 ? stored.total - 1 : 0,
    perUid,
    alertSent: alertWasDue ? false : stored.alertSent,
    ...(lastCounted === undefined ? {} : { lastCounted }),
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
 * An optional caller key: absent means the legacy path, present must match
 * the key pattern. Returns null when present but malformed; undefined when
 * absent. `undefined` must stay distinct from null: absent is allowed.
 */
function parseCallerKey(value: string | null): string | undefined | null {
  if (value === null) {
    return undefined;
  }
  return TURN_CALLER_KEY_PATTERN.test(value) ? value : null;
}

/**
 * An optional non-negative integer stamp: undefined when absent, null when
 * present but malformed.
 */
function parseStamp(value: string | null): number | undefined | null {
  if (value === null) {
    return undefined;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    return null;
  }
  const stamp = Number(value);
  return Number.isSafeInteger(stamp) ? stamp : null;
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
    const caller = parseCallerKey(url.searchParams.get("caller"));
    if (caller === null) {
      return json({ error: "bad_caller" }, 400);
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
          caller,
        );
        // A refusal records nothing; a non-counted repeat persists only when pruning changed the record.
        if (!decided.limited && (decided.counted !== false || next !== parsed)) {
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
    const caller = parseCallerKey(url.searchParams.get("caller"));
    const prevLast = parseStamp(url.searchParams.get("prevLast"));
    const reservedAt = parseStamp(url.searchParams.get("reservedAt"));
    if (caller === null || prevLast === null || reservedAt === null) {
      return json({ error: "bad_request" }, 400);
    }
    const alertWasDue = url.searchParams.get("alertWasDue") === "1";
    try {
      const accountCount = await this.state.blockConcurrencyWhile(async () => {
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
          caller,
          prevLast,
          reservedAt,
        );
        if (next !== null) {
          await this.state.storage.put({ [TURN_DAILY_KEY]: next });
          return next.perUid[String(uid)] ?? 0;
        }
        return parsed?.perUid[String(uid)] ?? 0;
      });
      return json({ ok: true, accountCount }, 200);
    } catch {
      return json({ error: "unavailable" }, 500);
    }
  }
}

/** Where the route addresses one check-and-record. */
function checkRequest(
  uid: number,
  limits: TurnDailyLimits,
  nowMs: number,
  callerKey?: string,
): Request {
  const params = new URLSearchParams({
    uid: String(uid),
    totalMax: String(limits.totalMax),
    perAccountMax: String(limits.perAccountMax),
    now: String(nowMs),
  });
  if (callerKey !== undefined) {
    params.set("caller", callerKey);
  }
  return new Request(`https://turn-daily/check?${params}`, { method: "POST" });
}

/**
 * Best-effort refund of a counted grant after an abandoned or failed mint:
 * never throws, and answers the account's count for the day after the
 * release, or null when the counter could not be reached.
 */
export async function releaseDailyGrant(
  namespace: TurnDailyNamespace,
  uid: number,
  day: string,
  alertWasDue: boolean,
  callerKey?: string,
  prevLast?: number,
  reservedAt?: number,
): Promise<number | null> {
  try {
    const params = new URLSearchParams({
      uid: String(uid),
      day,
      alertWasDue: alertWasDue ? "1" : "0",
    });
    if (callerKey !== undefined) {
      params.set("caller", callerKey);
    }
    if (prevLast !== undefined) {
      params.set("prevLast", String(prevLast));
    }
    if (reservedAt !== undefined) {
      params.set("reservedAt", String(reservedAt));
    }
    const response = await namespace
      .get(namespace.idFromName(TURN_DAILY_NAME))
      .fetch(new Request(`https://turn-daily/release?${params}`, { method: "POST" }));
    if (!response.ok) {
      return null;
    }
    const parsed = (await response.json()) as Record<string, unknown>;
    const accountCount = parsed["accountCount"];
    return typeof accountCount === "number" && Number.isInteger(accountCount) && accountCount >= 0
      ? accountCount
      : null;
  } catch {
    // Best effort: the mint already failed or the caller already left.
    return null;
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
  callerKey?: string,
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
      checkRequest(uid, limits, nowMs, callerKey),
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
    const counted = verdict["counted"];
    const accountCount = verdict["accountCount"];
    const prevLastCounted = verdict["prevLastCounted"];
    const extras = {
      ...(typeof counted === "boolean" ? { counted } : {}),
      ...(typeof accountCount === "number" && Number.isInteger(accountCount) && accountCount >= 0
        ? { accountCount }
        : {}),
      ...(typeof prevLastCounted === "number" && Number.isInteger(prevLastCounted) && prevLastCounted >= 0
        ? { prevLastCounted }
        : {}),
    };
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
        ...extras,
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
        ...(extras.accountCount === undefined ? {} : { accountCount: extras.accountCount }),
      };
    }
    return closed;
  } catch {
    return closed;
  }
}
