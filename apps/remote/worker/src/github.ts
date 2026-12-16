// SPDX-License-Identifier: Apache-2.0
/**
 * The relay's only two GitHub calls: exchanging an OAuth code and proving
 * a host bearer token belongs to a GitHub user. Host verifications are
 * cached per isolate, keyed by the token's SHA-256 — the token itself is
 * never stored.
 */
import { sha256Hex } from "./codec.js";
import { HOST_CACHE_TTL_S } from "./protocol.js";

/** A GitHub user, as far as the relay cares. */
export interface GitHubUser {
  id: number;
  login: string;
}

/** The OAuth app credentials the code exchange needs. */
export interface GitHubOAuthEnv {
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
}

interface CacheEntry {
  user: GitHubUser;
  expiresAt: number;
}

/** Verified host tokens, keyed by SHA-256 hex of the token. Isolate memory only. */
const hostCache = new Map<string, CacheEntry>();

/** Test-only: drop every cached verification. */
export function __clearHostCache(): void {
  hostCache.clear();
}

/** Exchange an OAuth code for a token, or null when GitHub refuses. */
export async function exchangeCode(
  code: string,
  env: GitHubOAuthEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  let response: Response;
  try {
    response = await fetchImpl("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
      }),
    });
  } catch {
    return null;
  }
  if (!response.ok) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return null;
  }
  const token = (parsed as Record<string, unknown>)?.["access_token"];
  return typeof token === "string" && token !== "" ? token : null;
}

/** What a host token check found: verified, rejected, or upstream failure. */
export type FetchUserStatus =
  | { kind: "ok"; user: GitHubUser }
  | { kind: "unauth" }
  | { kind: "upstream" };

/**
 * Who a GitHub token belongs to: `ok` caches 5 minutes by SHA-256;
 * `unauth` is a 401 (or any other 4xx) and records a rejection;
 * `upstream` is a 5xx, a throw, or an unreadable 200 and never records.
 */
export async function fetchUserStatus(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchUserStatus> {
  const key = await sha256Hex(token);
  const now = Date.now();
  const cached = hostCache.get(key);
  if (cached !== undefined && cached.expiresAt > now) {
    return { kind: "ok", user: cached.user };
  }
  if (cached !== undefined) {
    hostCache.delete(key);
  }
  let response: Response;
  try {
    response = await fetchImpl("https://api.github.com/user", {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "canopy-remote",
      },
    });
  } catch {
    return { kind: "upstream" };
  }
  if (!response.ok) {
    if (response.status >= 500) {
      return { kind: "upstream" };
    }
    return { kind: "unauth" };
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return { kind: "upstream" };
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record?.["id"] !== "number" || typeof record?.["login"] !== "string") {
    return { kind: "upstream" };
  }
  const user = { id: record["id"] as number, login: record["login"] as string };
  if (hostCache.size > 1000) {
    for (const [entryKey, entry] of hostCache) {
      if (entry.expiresAt <= now) {
        hostCache.delete(entryKey);
      }
    }
  }
  hostCache.set(key, { user, expiresAt: now + HOST_CACHE_TTL_S * 1000 });
  return { kind: "ok", user };
}

/** Who a GitHub token belongs to, or null on any non-200. */
export async function fetchUser(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubUser | null> {
  const status = await fetchUserStatus(token, fetchImpl);
  return status.kind === "ok" ? status.user : null;
}

/**
 * Verify a host bearer token, caching the answer 5 minutes by SHA-256 of
 * the token. Failures are never cached.
 */
export async function verifyHostToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubUser | null> {
  const status = await fetchUserStatus(token, fetchImpl);
  return status.kind === "ok" ? status.user : null;
}
