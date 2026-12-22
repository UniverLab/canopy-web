// SPDX-License-Identifier: Apache-2.0
/**
 * The guest lists the room keeps: the host-published allowlist of uids and
 * the live invites binding a code hash to a uid and a unix expiry. Split
 * out of room.ts; room.ts owns the sockets, this module owns the parsing
 * of the two lists.
 */

import type { RoomAttachment } from "./protocol.js";

/** The storage keys holding the guest allowlist and invites. */
export const GUEST_ALLOW_KEY = "guestAllow";
export const GUEST_INVITES_KEY = "guestInvites";
export const GUEST_ALLOW_BY_HOST_KEY = "guestAllowByHost";
export const GUEST_INVITES_BY_HOST_KEY = "guestInvitesByHost";
/** Synthetic map key for pre-per-host legacy lists. */
export const LEGACY_HOST_KEY = "";

/** Minimal socket shape needed by guest helpers (avoids importing room.ts). */
interface GuestSocketLike {
  deserializeAttachment(): RoomAttachment | null;
  close(code?: number, reason?: string): void;
}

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

/** Per-host stored allowlists, dropping empty or malformed entries. */
export function parseStoredAllowByHost(value: unknown): Map<string, number[]> {
  const result = new Map<string, number[]>();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return result;
  }
  for (const [hostId, raw] of Object.entries(value)) {
    const uids = parseStoredUids(raw);
    if (uids.length > 0) {
      result.set(hostId, uids);
    }
  }
  return result;
}

/** Per-host stored invites, dropping empty or malformed entries. */
export function parseStoredInvitesByHost(value: unknown): Map<string, GuestInvite[]> {
  const result = new Map<string, GuestInvite[]>();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return result;
  }
  for (const [hostId, raw] of Object.entries(value)) {
    const invites = parseStoredInvites(raw);
    if (invites.length > 0) {
      result.set(hostId, invites);
    }
  }
  return result;
}

/** Deep-copy a per-host allowlist map for storage. */
export function serializeAllowByHost(map: Map<string, number[]>): Record<string, number[]> {
  return Object.fromEntries(Array.from(map.entries(), ([hostId, uids]) => [hostId, [...uids]]));
}

/** Deep-copy a per-host invites map for storage. */
export function serializeInvitesByHost(map: Map<string, GuestInvite[]>): Record<string, GuestInvite[]> {
  return Object.fromEntries(
    Array.from(map.entries(), ([hostId, invites]) => [hostId, invites.map((invite) => ({ ...invite }))]),
  );
}

/** Load per-host maps when either new key is present; otherwise fold legacy keys under `""`. */
export function loadGuestState(stored: Map<string, unknown>): {
  allow: Map<string, number[]>;
  invites: Map<string, GuestInvite[]>;
  hasPerHost: boolean;
} {
  const hasPerHost =
    stored.get(GUEST_ALLOW_BY_HOST_KEY) !== undefined ||
    stored.get(GUEST_INVITES_BY_HOST_KEY) !== undefined;
  if (hasPerHost) {
    return {
      allow: parseStoredAllowByHost(stored.get(GUEST_ALLOW_BY_HOST_KEY)),
      invites: parseStoredInvitesByHost(stored.get(GUEST_INVITES_BY_HOST_KEY)),
      hasPerHost: true,
    };
  }
  const allow = new Map<string, number[]>();
  const legacyUids = parseStoredUids(stored.get(GUEST_ALLOW_KEY));
  if (legacyUids.length > 0) {
    allow.set(LEGACY_HOST_KEY, legacyUids);
  }
  const invites = new Map<string, GuestInvite[]>();
  const legacyInvites = parseStoredInvites(stored.get(GUEST_INVITES_KEY));
  if (legacyInvites.length > 0) {
    invites.set(LEGACY_HOST_KEY, legacyInvites);
  }
  return { allow, invites, hasPerHost: false };
}

/** First hostId carrying a live invite matching `hash` and `uid`, or null. */
export function findInviteHost(
  invitesByHost: Map<string, GuestInvite[]>,
  hash: string | null,
  uid: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): string | null {
  for (const [hostId, invites] of invitesByHost) {
    if (hasLiveInvite(invites, hash, uid, nowSec)) {
      return hostId;
    }
  }
  return null;
}

/** Deduped union of all hosts' allowlisted uids. */
export function flattenUids(allowByHost: Map<string, number[]>): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const uids of allowByHost.values()) {
    for (const uid of uids) {
      if (!seen.has(uid)) {
        seen.add(uid);
        out.push(uid);
      }
    }
  }
  return out;
}

/** Deduped union of all hosts' invites by code_hash. */
export function flattenInvites(invitesByHost: Map<string, GuestInvite[]>): GuestInvite[] {
  const out: GuestInvite[] = [];
  const seen = new Set<string>();
  for (const invites of invitesByHost.values()) {
    for (const invite of invites) {
      if (!seen.has(invite.code_hash)) {
        seen.add(invite.code_hash);
        out.push(invite);
      }
    }
  }
  return out;
}

/** True when any host's allowlist includes `uid`. */
export function isUidAllowed(allowByHost: Map<string, number[]>, uid: number): boolean {
  for (const uids of allowByHost.values()) {
    if (uids.includes(uid)) {
      return true;
    }
  }
  return false;
}

/** True when any host allowlists `uid` or holds a live invite bound to `uid`. */
export function isGuestListed(
  allowByHost: Map<string, number[]>,
  invitesByHost: Map<string, GuestInvite[]>,
  uid: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (isUidAllowed(allowByHost, uid)) {
    return true;
  }
  for (const invites of invitesByHost.values()) {
    if (invites.some((invite) => invite.uid === uid && invite.expires > nowSec)) {
      return true;
    }
  }
  return false;
}

/** True when a guest belongs to `hostId` (legacy guests match every host). */
export function guestMatchesHost(guest: RoomAttachment, hostId: string): boolean {
  return !guest.invited_by || guest.invited_by === hostId;
}

/** True when a guest socket with `login` already exists for `hostId` (or any host when omitted). */
export function hasGuestLogin(sockets: readonly GuestSocketLike[], login: string, hostId?: string): boolean {
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (
      attachment?.role === "guest" &&
      attachment.login === login &&
      (!hostId || !attachment.invited_by || attachment.invited_by === hostId)
    ) {
      return true;
    }
  }
  return false;
}

/** Close guests revoked by `hostId`, and legacy guests no longer allowed by any host. */
export function pruneRevokedGuests(
  sockets: readonly GuestSocketLike[],
  hostId: string,
  uids: number[],
  allowByHost: Map<string, number[]>,
): void {
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role !== "guest") {
      continue;
    }
    const revoked =
      attachment.uid === undefined ||
      (attachment.invited_by === hostId && !uids.includes(attachment.uid)) ||
      (!attachment.invited_by && !isUidAllowed(allowByHost, attachment.uid));
    if (revoked) {
      socket.close(4003, "not_invited");
    }
  }
}

/** Replace one host's guest lists; clears the legacy bucket on the first per-host write. */
export function applyGuestAllow(
  allowByHost: Map<string, number[]>,
  invitesByHost: Map<string, GuestInvite[]>,
  hostId: string,
  parsed: { uids: number[]; invites: GuestInvite[] },
  hasPerHost: boolean,
): void {
  if (!hasPerHost) {
    allowByHost.delete(LEGACY_HOST_KEY);
    invitesByHost.delete(LEGACY_HOST_KEY);
  }
  if (parsed.uids.length > 0) {
    allowByHost.set(hostId, parsed.uids);
  } else {
    allowByHost.delete(hostId);
  }
  if (parsed.invites.length > 0) {
    invitesByHost.set(hostId, parsed.invites);
  } else {
    invitesByHost.delete(hostId);
  }
}
