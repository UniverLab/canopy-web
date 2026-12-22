// SPDX-License-Identifier: Apache-2.0
/**
 * The guest lists the room keeps: the host-published allowlist of uids and
 * the live invites binding a code hash to a uid and a unix expiry. Split
 * out of room.ts; room.ts owns the sockets, this module owns the parsing
 * of the two lists.
 */

/** The storage keys holding the guest allowlist and invites. */
export const GUEST_ALLOW_KEY = "guestAllow";
export const GUEST_INVITES_KEY = "guestInvites";

/** One host-published guest invite: hash of the code, bound uid, unix expiry. */
export interface GuestInvite {
  code_hash: string;
  uid: number;
  expires: number;
}

export const INVITE_HASH_PATTERN = /^[0-9a-f]{64}$/;

/** A stored allowlist, or empty when the stored value is malformed. */
export function parseStoredUids(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const uids: number[] = [];
  for (const uid of value) {
    if (typeof uid === "number" && Number.isSafeInteger(uid) && uid > 0 && !uids.includes(uid)) {
      uids.push(uid);
    }
  }
  return uids;
}

/** Stored invites, or empty when the stored value is malformed. */
export function parseStoredInvites(value: unknown): GuestInvite[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const invites: GuestInvite[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const hash = record["code_hash"];
    const uid = record["uid"];
    const expires = record["expires"];
    if (typeof hash !== "string" || !INVITE_HASH_PATTERN.test(hash) || seen.has(hash)) {
      continue;
    }
    if (typeof uid !== "number" || !Number.isSafeInteger(uid) || uid <= 0) {
      continue;
    }
    if (typeof expires !== "number" || !Number.isSafeInteger(expires)) {
      continue;
    }
    seen.add(hash);
    invites.push({ code_hash: hash, uid, expires });
  }
  return invites;
}

/**
 * The host's invite list, or null when the body is malformed. New hosts send
 * `{"t":"guest_allow","uids":[...],"invites":[{code_hash,uid,expires}]}`; old
 * hosts omit `invites`, which reads tolerantly as `[]`, never rejected.
 * Every uid is a positive safe integer, every invite a 64-hex hash with a
 * bound uid and a unix expiry. Duplicates collapse, order kept.
 */
export function parseGuestAllow(body: unknown): { uids: number[]; invites: GuestInvite[] } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  const hasInvites = keys.length === 3;
  if (record["t"] !== "guest_allow" || !Array.isArray(record["uids"])) {
    return null;
  }
  if (keys.length === 2) {
    if (!keys.includes("t") || !keys.includes("uids")) {
      return null;
    }
  } else if (hasInvites) {
    if (!keys.includes("t") || !keys.includes("uids") || !keys.includes("invites")) {
      return null;
    }
  } else {
    return null;
  }
  const uids: number[] = [];
  for (const uid of record["uids"] as unknown[]) {
    if (typeof uid !== "number" || !Number.isSafeInteger(uid) || uid <= 0) {
      return null;
    }
    if (!uids.includes(uid)) {
      uids.push(uid);
    }
  }
  if (!hasInvites) {
    return { uids, invites: [] };
  }
  if (!Array.isArray(record["invites"])) {
    return null;
  }
  const invites: GuestInvite[] = [];
  const seen = new Set<string>();
  for (const entry of record["invites"] as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return null;
    }
    const invite = entry as Record<string, unknown>;
    const inviteKeys = Object.keys(invite);
    if (
      inviteKeys.length !== 3 ||
      !inviteKeys.includes("code_hash") ||
      !inviteKeys.includes("uid") ||
      !inviteKeys.includes("expires")
    ) {
      return null;
    }
    const hash = invite["code_hash"];
    const uid = invite["uid"];
    const expires = invite["expires"];
    if (typeof hash !== "string" || !INVITE_HASH_PATTERN.test(hash)) {
      return null;
    }
    if (typeof uid !== "number" || !Number.isSafeInteger(uid) || uid <= 0) {
      return null;
    }
    if (typeof expires !== "number" || !Number.isSafeInteger(expires)) {
      return null;
    }
    if (!seen.has(hash)) {
      seen.add(hash);
      invites.push({ code_hash: hash, uid, expires });
    }
  }
  return { uids, invites };
}

/**
 * True when `hash` matches a live invite bound to `uid`.
 * O(invites) per guest door hit; every failure looks the same.
 */
export function hasLiveInvite(
  invites: GuestInvite[],
  hash: string | null,
  uid: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (hash === null || !INVITE_HASH_PATTERN.test(hash)) {
    return false;
  }
  for (const invite of invites) {
    if (invite.code_hash === hash && invite.uid === uid && invite.expires > nowSec) {
      return true;
    }
  }
  return false;
}
