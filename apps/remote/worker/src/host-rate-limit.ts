// SPDX-License-Identifier: Apache-2.0
/**
 * The per-address brake on rejected host bearers: after too many GitHub
 * rejections from one client address in a sliding window, the doors stop
 * asking GitHub and answer 429 instead. One Durable Object instance per
 * address (named by the address), holding that address's failure stamps.
 * A successful check neither records nor clears: only failures count, and
 * old ones age out of the window.
 */
import { applySecurityHeaders } from "./protocol.js";

/** Rejections that still count: at most this many per window. */
export const RATE_LIMIT_MAX = 10;

/** How long a rejection counts, in seconds. */
export const RATE_LIMIT_WINDOW_S = 600;

/** The stub surface the doors use: one named instance per address. */
export interface HostRateLimitNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): HostRateLimitStub;
}

/** One named rate-limit instance, narrowed to the call the doors make. */
export interface HostRateLimitStub {
  fetch(request: Request): Promise<Response>;
}

/** The storage surface the limiter needs; the runtime state and the test fake both satisfy it. */
export interface HostRateLimitState {
  storage: {
    get(keys: string[]): Promise<Map<string, unknown>>;
    put(entries: Record<string, unknown>): Promise<void>;
  };
}

/** Storage key for an address's failure stamps (epoch seconds, oldest first). */
function keyFor(ip: string): string {
  return `fail:${ip}`;
}

/** Drop stamps at or past the window's edge; the survivors still count. */
function prune(stamps: number[], nowS: number): number[] {
  return stamps.filter((stamp) => typeof stamp === "number" && nowS - stamp < RATE_LIMIT_WINDOW_S);
}

/** Whole seconds since the epoch, the unit the stamps keep. */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * One address's failure stamps. The doors never touch this directly:
 * they go through `rateLimited` and `recordFailure`, which name the
 * instance by address and speak this fetch protocol.
 */
export class HostRateLimit {
  constructor(private readonly state: HostRateLimitState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const ip = url.searchParams.get("ip") ?? "";
    if (ip === "") {
      return json({ error: "bad_ip" }, 400);
    }
    if (request.method === "GET" && url.pathname === "/check") {
      const stamps = prune(await this.load(ip), nowSeconds());
      if (stamps.length < RATE_LIMIT_MAX) {
        return json({ limited: false, retryAfter: 0 }, 200);
      }
      const oldest = stamps.reduce((a, b) => Math.min(a, b));
      return json({ limited: true, retryAfter: Math.max(1, oldest + RATE_LIMIT_WINDOW_S - nowSeconds()) }, 200);
    }
    if (request.method === "POST" && url.pathname === "/record") {
      const stamps = [...prune(await this.load(ip), nowSeconds()), nowSeconds()];
      await this.state.storage.put({ [keyFor(ip)]: stamps });
      return json({ ok: true }, 200);
    }
    return json({ error: "not_found" }, 404);
  }

  /** The address's stamps as stored, unpruned; the routes prune on use. */
  private async load(ip: string): Promise<number[]> {
    const stored = await this.state.storage.get([keyFor(ip)]);
    const raw = stored.get(keyFor(ip));
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter((stamp): stamp is number => typeof stamp === "number");
  }
}

/** Where the doors address the check and record routes. */
function checkRequest(ip: string): Request {
  return new Request(`https://host-rate-limit/check?ip=${encodeURIComponent(ip)}`);
}

/** Where the doors address the record route. */
function recordRequest(ip: string): Request {
  return new Request(`https://host-rate-limit/record?ip=${encodeURIComponent(ip)}`, { method: "POST" });
}

/**
 * Whether `ip` already spent its failure budget: 10 rejections in the
 * last 10 minutes. A sick limiter fails open — the doors ask GitHub —
 * because a dead counter must not lock every host out.
 */
export async function rateLimited(
  namespace: HostRateLimitNamespace,
  ip: string,
): Promise<{ limited: boolean; retryAfter: number }> {
  const open = { limited: false, retryAfter: 0 };
  try {
    const response = await namespace.get(namespace.idFromName(ip)).fetch(checkRequest(ip));
    if (!response.ok) {
      return open;
    }
    const parsed = (await response.json()) as Record<string, unknown>;
    if (parsed["limited"] !== true) {
      return open;
    }
    const retryAfter = parsed["retryAfter"];
    return {
      limited: true,
      retryAfter: typeof retryAfter === "number" && retryAfter > 0 ? Math.ceil(retryAfter) : RATE_LIMIT_WINDOW_S,
    };
  } catch {
    return open;
  }
}

/**
 * Count one GitHub rejection against `ip`. Best effort: a lost stamp
 * only delays the brake, so failures never block the 401 below.
 */
export async function recordFailure(namespace: HostRateLimitNamespace, ip: string): Promise<void> {
  try {
    await namespace.get(namespace.idFromName(ip)).fetch(recordRequest(ip));
  } catch {
    // A missing stamp still answers 401 below.
  }
}
