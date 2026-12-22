// SPDX-License-Identifier: Apache-2.0
/**
 * The TURN grant quota the room keeps: one grant-stamp list per uid, pruned
 * to a window and persisted in storage so it survives eviction and restarts.
 * Split out of room.ts; room.ts owns the sockets, this module owns the grant
 * store plus the probe/grant path constants the Worker route calls.
 */

/**
 * The Worker's internal TURN probe: `GET /internal/turn?uid=&login=`
 * answers whether `uid` belongs to this room, whether the room holds a
 * paired device, and whether a verified host socket is connected. Served
 * before the upgrade check; only the Worker binding calls it, never a
 * browser.
 */
export const TURN_PROBE_PATH = "/internal/turn";

/** Answer from the room's internal TURN probe. */
export interface TurnProbeResult {
  inRoom: boolean;
  hasPairedDevice: boolean;
  hasHost: boolean;
}

/** Positive-integer `?owner=` query parameter, or null when absent or malformed. */
export function parseOwnerParam(url: URL): number | null {
  const value = url.searchParams.get("owner");
  if (value === null || !/^[1-9][0-9]*$/.test(value)) {
    return null;
  }
  const uid = Number(value);
  return Number.isSafeInteger(uid) ? uid : null;
}

/**
 * The Worker's internal TURN grant counter: `GET /internal/turn-grant?uid=`
 * answers whether `uid` already spent its grants window, and
 * `POST /internal/turn-grant?uid=` records one granted mint. One counter
 * per uid, kept in storage so it survives eviction and restarts.
 */
export const TURN_GRANT_PATH = "/internal/turn-grant";

/** Most grants a uid mints per window; the next one is refused. */
export const TURN_GRANTS_MAX = 20;

/** The grants window, in milliseconds. */
export const TURN_GRANTS_WINDOW_MS = 3600000;

/** The storage key holding the per-uid TURN grant stamps. */
export const TURN_GRANTS_KEY = "turnGrants";

/**
 * Stored TURN grant stamps per uid, or empty when the stored value is
 * malformed. Malformed uids and stamps are dropped, valid ones kept.
 */
export function parseStoredGrants(value: unknown): Map<number, number[]> {
  const grants = new Map<number, number[]>();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return grants;
  }
  for (const [key, stamps] of Object.entries(value)) {
    if (!/^[1-9][0-9]*$/.test(key) || !Array.isArray(stamps)) {
      continue;
    }
    const uid = Number(key);
    if (!Number.isSafeInteger(uid)) {
      continue;
    }
    const fresh = stamps.filter(
      (stamp): stamp is number => typeof stamp === "number" && Number.isFinite(stamp),
    );
    if (fresh.length > 0) {
      grants.set(uid, fresh);
    }
  }
  return grants;
}

/** The grant stamps per uid as a storable record, newest last per uid. */
export function serializeTurnGrants(grants: Map<number, number[]>): Record<string, number[]> {
  return Object.fromEntries(
    [...grants].map(([uid, stamps]) => [String(uid), [...stamps]]),
  );
}

/** Drop every TURN grant stamp older than the window, and empty uids. */
export function pruneTurnGrants(grants: Map<number, number[]>, now: number): void {
  for (const [uid, stamps] of grants) {
    const fresh = stamps.filter((stamp) => now - stamp < TURN_GRANTS_WINDOW_MS);
    if (fresh.length === 0) {
      grants.delete(uid);
    } else {
      grants.set(uid, fresh);
    }
  }
}

/**
 * True when `uid` already spent its grants window. A missing uid fails
 * closed: limited, so no probe without an identity mints.
 */
export function checkTurnLimited(
  grants: Map<number, number[]>,
  uid: number | null,
  now: number,
): boolean {
  if (uid === null) {
    return true;
  }
  pruneTurnGrants(grants, now);
  return (grants.get(uid) ?? []).length >= TURN_GRANTS_MAX;
}

/**
 * Record one granted mint for `uid`: prune and push; the caller persists.
 * True when already limited — nothing is recorded then — or the uid is
 * missing.
 */
export function recordTurnGrant(
  grants: Map<number, number[]>,
  uid: number | null,
  now: number,
): boolean {
  if (uid === null) {
    return true;
  }
  pruneTurnGrants(grants, now);
  const stamps = grants.get(uid) ?? [];
  if (stamps.length >= TURN_GRANTS_MAX) {
    return true;
  }
  stamps.push(now);
  grants.set(uid, stamps);
  return false;
}
