// SPDX-License-Identifier: Apache-2.0
// The relay's auth HTTP: who the session cookie says this browser is, and
// signing out of it. The Worker answers 401 without a session cookie,
// 200 {login} with one; POST /auth/logout clears the cookie.
//
// The session cookie is HttpOnly, so the page cannot see it: a readable
// cr_hint cookie (the worker mirrors the session's presence with it, the
// primary signal) plus a localStorage hint (the terminal-prefs pattern,
// fail-open when storage is denied, secondary) record whether a session
// likely exists, and fetchLogin skips its /auth/me request when neither
// says so — the signed-out landing makes zero requests and logs zero 401s.
// The hints are armed on sign-in click and on every 200, cleared on 401
// and logout.

import { SESSION_HINT_COOKIE } from "../../worker/src/protocol.js";
import { clearTurnCache } from "./peer.js";
import { clearAllPushSubscriptions } from "./push.js";

/** localStorage hint: "1" while a relay session likely exists. */
export const SESSION_HINT_KEY = "canopy.remote.session";

/** One-time sessionStorage flag: the next sign-in paint shows the expiry notice. */
export const SESSION_EXPIRED_NOTICE_KEY = "canopy.remote.session-expired";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether a session is hinted. Fail open: any unreadable state fetches, so
 * signed-in boot never breaks on storage (private mode, denied webviews).
 */
function hintArmed(): boolean {
  try {
    const store = storage();
    return store === null || store.getItem(SESSION_HINT_KEY) === "1";
  } catch {
    return true;
  }
}

/** Record that a relay session likely exists (sign-in click, 200). */
export function armSessionHint(): void {
  try {
    storage()?.setItem(SESSION_HINT_KEY, "1");
  } catch {
    // A browser that cannot remember still signs in; it just fetches.
  }
}

/** Forget the session hint (401, logout). The relay session is gone, so the TURN credentials minted under it go too. */
export function clearSessionHint(): void {
  clearTurnCache();
  try {
    storage()?.removeItem(SESSION_HINT_KEY);
  } catch {
    // Forgetting is best effort; a stale hint self-heals on the next 401.
  }
  try {
    document.cookie = `${SESSION_HINT_COOKIE}=; Max-Age=0; Path=/; Secure; SameSite=Strict`;
  } catch {
    // Same: an unreadable cookie jar cannot hold a stale hint either.
  }
}

/**
 * Whether the readable hint cookie is present. The relay sets cr_hint=1
 * beside the HttpOnly session cookie, so its presence is the primary
 * signal. Fail open: when the cookies cannot be read, the fetch goes out.
 */
function sessionCookiePresent(): boolean {
  let cookies: string;
  try {
    cookies = globalThis.document?.cookie ?? "";
  } catch {
    return true;
  }
  for (const part of cookies.split(";")) {
    const eq = part.indexOf("=");
    const name = (eq === -1 ? part : part.slice(0, eq)).trim();
    if (name !== SESSION_HINT_COOKIE) {
      continue;
    }
    // A cleared hint lingers as an empty value where the delete did not
    // take; only a value reads as a session.
    if ((eq === -1 ? "" : part.slice(eq + 1)).trim() !== "") {
      return true;
    }
  }
  return false;
}

/** True while either session hint says a session likely exists. */
export function sessionHinted(): boolean {
  return hintArmed() || sessionCookiePresent();
}

function noticeStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Remember that the session ended by expiry; the sign-in screen reads it once. */
export function armSessionExpiredNotice(): void {
  try {
    noticeStorage()?.setItem(SESSION_EXPIRED_NOTICE_KEY, "1");
  } catch {
    // A browser that cannot remember still signs out; it just lands quietly.
  }
}

/**
 * True once when arriving from an expired session; removes the flag, so a
 * normal first visit (or a second paint) shows no notice.
 */
export function takeSessionExpiredNotice(): boolean {
  try {
    const store = noticeStorage();
    if (store === null) {
      return false;
    }
    const found = store.getItem(SESSION_EXPIRED_NOTICE_KEY) === "1";
    store.removeItem(SESSION_EXPIRED_NOTICE_KEY);
    return found;
  } catch {
    return false;
  }
}

async function fetchMeBody(fetchImpl: typeof fetch = fetch): Promise<Record<string, unknown> | null> {
  if (!hintArmed() && !sessionCookiePresent()) {
    return null;
  }
  let res: Response;
  try {
    res = await fetchImpl("/auth/me");
  } catch {
    return null;
  }
  if (res.status === 401) {
    clearSessionHint();
    return null;
  }
  if (!res.ok) {
    return null;
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) {
    return null;
  }
  return body as Record<string, unknown>;
}

/**
 * The identity behind the session cookie, or null when signed out. A
 * response without a numeric uid reads as signed out: the guest flow
 * needs both fields. Skips the request entirely when no session is
 * hinted and no session cookie reads (fail open: an unreadable hint
 * still fetches, so signed-in boot never breaks on storage).
 */
export async function fetchIdentity(
  fetchImpl: typeof fetch = fetch,
): Promise<{ login: string; uid: number } | null> {
  const body = await fetchMeBody(fetchImpl);
  if (
    body !== null &&
    typeof body.login === "string" &&
    typeof body.uid === "number" &&
    Number.isSafeInteger(body.uid)
  ) {
    armSessionHint();
    return { login: body.login, uid: body.uid };
  }
  return null;
}

/**
 * The login behind the session cookie, or null when signed out. Kept
 * for the non-guest flows; the guest flow uses fetchIdentity instead.
 */
export async function fetchLogin(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const body = await fetchMeBody(fetchImpl);
  if (body !== null && typeof body.login === "string") {
    armSessionHint();
    return body.login;
  }
  return null;
}

/**
 * Clear the relay session; throws when the request fails. Every push
 * subscription of this browser goes first, for all hosts: a signed-out
 * browser must not keep receiving — or keep holding — a host's pushes.
 */
export async function signOut(fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    await clearAllPushSubscriptions();
  } catch {
    // Best effort: a stale registration never blocks the sign-out itself.
  }
  let res: Response;
  try {
    res = await fetchImpl("/auth/logout", { method: "POST" });
  } catch {
    throw new Error("Could not reach the relay");
  }
  if (!res.ok) {
    throw new Error(`Could not sign out (${res.status})`);
  }
  clearSessionHint();
}
