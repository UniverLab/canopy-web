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
 * Who a GitHub token belongs to: `ok` is a 200 naming a numeric id and a
 * login; `unauth` is any 4xx; `upstream` is a 5xx, a throw, or an
 * unreadable 200. Pure: no caching — the caller decides what to remember.
 */
export async function fetchUserStatus(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchUserStatus> {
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
  return { kind: "ok", user: { id: record["id"] as number, login: record["login"] as string } };
}

/** The OAuth app credentials the host check needs; absent fails closed. */
export interface HostVerifyEnv {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

/**
 * Whether `token` was issued to this app: ask GitHub's check-token
 * endpoint with HTTP Basic client credentials. A 200 whose `user.id`
 * matches `userId` is `ok`; a 200 naming another user, or any 4xx
 * (GitHub answers 404 when the token is not this app's), is `unauth`;
 * any other status, a throw, or an unreadable 200 is `upstream`.
 */
export async function checkAppToken(
  token: string,
  userId: number,
  env: HostVerifyEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<"ok" | "unauth" | "upstream"> {
  const clientId = env.GITHUB_CLIENT_ID;
  const clientSecret = env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return "upstream";
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `https://api.github.com/applications/${encodeURIComponent(clientId)}/token`,
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
          "content-type": "application/json",
          "user-agent": "canopy-remote",
        },
        body: JSON.stringify({ access_token: token }),
      },
    );
  } catch {
    return "upstream";
  }
  if (!response.ok) {
    if (response.status >= 500) {
      return "upstream";
    }
    return "unauth";
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return "upstream";
  }
  const appUser = (parsed as Record<string, unknown>)?.["user"] as
    | Record<string, unknown>
    | undefined;
  if (typeof appUser?.["id"] !== "number") {
    return "upstream";
  }
  return appUser["id"] === userId ? "ok" : "unauth";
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
 * Verify a host bearer token: a verified-cache hit answers at once,
 * otherwise `/user` and then the app check-token endpoint run one after
 * the other. Only a full pass is cached, 5 minutes by SHA-256 of the
 * token; anything else is never cached.
 */
export async function verifyHostStatus(
  token: string,
  env: HostVerifyEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchUserStatus> {
  const key = await sha256Hex(token);
  const now = Date.now();
  const cached = hostCache.get(key);
  if (cached !== undefined) {
    if (cached.expiresAt > now) {
      return { kind: "ok", user: cached.user };
    }
    hostCache.delete(key);
  }
  const userStatus = await fetchUserStatus(token, fetchImpl);
  if (userStatus.kind !== "ok") {
    return userStatus;
  }
  const appCheck = await checkAppToken(token, userStatus.user.id, env, fetchImpl);
  if (appCheck === "upstream") {
    return { kind: "upstream" };
  }
  if (appCheck === "unauth") {
    return { kind: "unauth" };
  }
  if (hostCache.size > 1000) {
    for (const [entryKey, entry] of hostCache) {
      if (entry.expiresAt <= now) {
        hostCache.delete(entryKey);
      }
    }
  }
  hostCache.set(key, { user: userStatus.user, expiresAt: now + HOST_CACHE_TTL_S * 1000 });
  return userStatus;
}

/**
 * Verify a host bearer token, caching passes 5 minutes by SHA-256 of the
 * token. Failures are never cached.
 */
export async function verifyHostToken(
  token: string,
  env: HostVerifyEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubUser | null> {
  const status = await verifyHostStatus(token, env, fetchImpl);
  return status.kind === "ok" ? status.user : null;
}
