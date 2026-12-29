// SPDX-License-Identifier: Apache-2.0
/**
 * The host sign-in state the room keeps: which offline hosts were last
 * rejected with a 401, and the host directory mapping host ids to owners.
 * Split out of room.ts (750 lines); room.ts owns the sockets, this module
 * owns the parsing, caps and pruning of the two maps.
 */
import { timingSafeEqual } from "./codec.js";
import {
  HOST_LOOKUP_PATH,
  HOST_REJECTED_PATH,
  HOST_SEEN_PATH,
  MAX_DIRECTORY_HOSTS,
  MAX_REJECTED_HOSTS,
  applySecurityHeaders,
  type HostItem,
} from "./protocol.js";
import type { LostHostsMap } from "./room-hosts.js";

/** One rejected host: when the 401 landed (unix seconds) and its label. */
export interface RejectedEntry {
  rejected_at: number;
  label: string;
}

/** Rejected hosts by host id. */
export type RejectedMap = Record<string, RejectedEntry>;

/** One directory row: owner uid, label, seen time (unix seconds), and optional token SHA-256 hex. */
export interface DirectoryEntry {
  uid: number;
  label: string;
  seen_at: number;
  token_hash?: string;
}

/** The host directory by host id. */
export type DirectoryMap = Record<string, DirectoryEntry>;

const HOST_ID_PATTERN = /^[0-9a-f]{16}$/;
const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();

/** A stored rejected map, or empty when the stored value is malformed. */
export function parseStoredRejected(value: unknown): RejectedMap {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: RejectedMap = {};
  for (const [hostId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!HOST_ID_PATTERN.test(hostId)) {
      continue;
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rejectedAt = record["rejected_at"];
    const label = record["label"];
    if (
      typeof rejectedAt !== "number" ||
      !Number.isSafeInteger(rejectedAt) ||
      rejectedAt <= 0 ||
      typeof label !== "string" ||
      label.length < 1 ||
      label.length > 64
    ) {
      continue;
    }
    out[hostId] = { rejected_at: rejectedAt, label };
  }
  return out;
}

/** A stored directory map, or empty when the stored value is malformed. */
export function parseStoredDirectory(value: unknown): DirectoryMap {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: DirectoryMap = {};
  for (const [hostId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!HOST_ID_PATTERN.test(hostId)) {
      continue;
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const uid = record["uid"];
    const label = record["label"];
    const seenAt = record["seen_at"];
    if (typeof uid !== "number" || !Number.isSafeInteger(uid) || uid <= 0) {
      continue;
    }
    if (typeof label !== "string" || label.length < 1 || label.length > 64) {
      continue;
    }
    if (typeof seenAt !== "number" || !Number.isSafeInteger(seenAt) || seenAt <= 0) {
      continue;
    }
    const tokenHash = record["token_hash"];
    if (tokenHash !== undefined && (typeof tokenHash !== "string" || !TOKEN_HASH_PATTERN.test(tokenHash))) {
      continue;
    }
    const parsed: DirectoryEntry = { uid, label, seen_at: seenAt };
    if (tokenHash !== undefined) {
      parsed.token_hash = tokenHash;
    }
    out[hostId] = parsed;
  }
  return out;
}

/** Drop the oldest rejected entries past the cap, oldest `rejected_at` first. */
export function pruneRejected(map: RejectedMap): RejectedMap {
  const ids = Object.keys(map);
  if (ids.length <= MAX_REJECTED_HOSTS) {
    return map;
  }
  const ordered = ids.sort((left, right) => (map[left]?.rejected_at ?? 0) - (map[right]?.rejected_at ?? 0));
  const keep = new Set(ordered.slice(ordered.length - MAX_REJECTED_HOSTS));
  const out: RejectedMap = {};
  for (const id of keep) {
    const entry = map[id];
    if (entry !== undefined) {
      out[id] = entry;
    }
  }
  return out;
}

/** Drop the oldest directory entries past the cap, oldest `seen_at` first. */
export function pruneDirectory(map: DirectoryMap): DirectoryMap {
  const ids = Object.keys(map);
  if (ids.length <= MAX_DIRECTORY_HOSTS) {
    return map;
  }
  const ordered = ids.sort((left, right) => (map[left]?.seen_at ?? 0) - (map[right]?.seen_at ?? 0));
  const keep = new Set(ordered.slice(ordered.length - MAX_DIRECTORY_HOSTS));
  const out: DirectoryMap = {};
  for (const id of keep) {
    const entry = map[id];
    if (entry !== undefined) {
      out[id] = entry;
    }
  }
  return out;
}

/**
 * The offline rejected hosts as `needs_login` items, sorted by host id.
 * Live ids are skipped: a connected host is online, never expired.
 */
export function needsLoginItems(rejected: RejectedMap, liveIds: Set<string>): HostItem[] {
  const items: HostItem[] = [];
  for (const [hostId, entry] of Object.entries(rejected)) {
    if (liveIds.has(hostId)) {
      continue;
    }
    items.push({ host_id: hostId, label: entry.label, state: "needs_login" });
  }
  items.sort((left, right) => (left.host_id < right.host_id ? -1 : left.host_id > right.host_id ? 1 : 0));
  return items;
}

/** The sign-in maps a room keeps, borrowed for one internal call. */
export interface HostAuthMaps {
  rejected: RejectedMap;
  directory: DirectoryMap;
  /** Recently dropped hosts; absent for callers without drop state. */
  lostHosts?: LostHostsMap;
}

function authJson(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

function validHostId(value: string | null): value is string {
  return value !== null && /^[0-9a-f]{16}$/.test(value);
}

function validLabel(value: string | null): value is string {
  return value !== null && value.length >= 1 && value.length <= 64;
}

/**
 * The Worker's internal host-auth endpoints, served before the upgrade
 * check like the hosts probe: the Worker binding calls them, never a
 * browser. Query params carry the payload so the sync fetch never reads
 * a body. Null when the request targets none of these paths.
 *
 * - `GET /internal/host-lookup?host_id=...&token_hash=...` answers the
 *   directory row `{uid, label}` (plus `token_matched` when `token_hash`
 *   is provided; the stored hash is never returned) or 404 `unknown`.
 * - `POST /internal/host-seen?host_id=...&uid=...&label=...&token_hash=...`
 *   records a verified host in the directory.
 * - `POST /internal/host-rejected?host_id=...&label=...&rejected_at=...`
 *   records a 401 rejection and repushes the hosts list.
 */
export function handleHostAuthRequest(
  request: Request,
  maps: HostAuthMaps,
  save: () => void,
  broadcastHosts: () => void,
): Response | null {
  const url = new URL(request.url);
  if (url.pathname === HOST_LOOKUP_PATH) {
    if (request.method !== "GET") {
      return authJson({ error: "method_not_allowed" }, 405);
    }
    const hostId = url.searchParams.get("host_id");
    const tokenHash = url.searchParams.get("token_hash");
    if (!validHostId(hostId) || (tokenHash !== null && !TOKEN_HASH_PATTERN.test(tokenHash))) {
      return authJson({ error: "bad_request" }, 400);
    }
    const entry = maps.directory[hostId];
    if (entry === undefined) {
      return authJson({ error: "unknown" }, 404);
    }
    if (tokenHash === null) {
      return authJson({ uid: entry.uid, label: entry.label }, 200);
    }
    const tokenMatched =
      entry.token_hash !== undefined &&
      timingSafeEqual(encoder.encode(entry.token_hash), encoder.encode(tokenHash));
    return authJson({ uid: entry.uid, label: entry.label, token_matched: tokenMatched }, 200);
  }
  if (url.pathname === HOST_SEEN_PATH) {
    if (request.method !== "POST") {
      return authJson({ error: "method_not_allowed" }, 405);
    }
    const hostId = url.searchParams.get("host_id");
    const uid = Number(url.searchParams.get("uid"));
    const label = url.searchParams.get("label");
    const tokenHash = url.searchParams.get("token_hash");
    if (
      !validHostId(hostId) ||
      !Number.isSafeInteger(uid) ||
      uid <= 0 ||
      !validLabel(label) ||
      (tokenHash !== null && !TOKEN_HASH_PATTERN.test(tokenHash))
    ) {
      return authJson({ error: "bad_request" }, 400);
    }
    const entry: DirectoryEntry = { uid, label, seen_at: Math.floor(Date.now() / 1000) };
    if (tokenHash !== null) {
      entry.token_hash = tokenHash;
    }
    maps.directory = pruneDirectory({
      ...maps.directory,
      [hostId]: entry,
    });
    save();
    return authJson({ ok: true }, 200);
  }
  if (url.pathname === HOST_REJECTED_PATH) {
    if (request.method !== "POST") {
      return authJson({ error: "method_not_allowed" }, 405);
    }
    const hostId = url.searchParams.get("host_id");
    const label = url.searchParams.get("label");
    const rejectedAt = Number(url.searchParams.get("rejected_at"));
    if (!validHostId(hostId) || !validLabel(label) || !Number.isSafeInteger(rejectedAt) || rejectedAt <= 0) {
      return authJson({ error: "bad_request" }, 400);
    }
    maps.rejected = pruneRejected({
      ...maps.rejected,
      [hostId]: { rejected_at: rejectedAt, label },
    });
    // A rejection beats a drop: the host needs a fresh sign-in, not a wait.
    if (maps.lostHosts !== undefined) {
      delete maps.lostHosts[hostId];
    }
    save();
    broadcastHosts();
    return authJson({ ok: true }, 200);
  }
  return null;
}
