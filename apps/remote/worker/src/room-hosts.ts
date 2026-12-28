// SPDX-License-Identifier: Apache-2.0
/**
 * Host-socket queries for the room: counting distinct host ids, testing one
 * id's presence, and closing the socket holding an id. Pure over the socket
 * list, so the room passes what it already holds and keeps no extra state.
 */
import { MAX_HOSTS, RECONNECT_GRACE_MS, type HostItem, type RoomAttachment } from "./protocol.js";
import { needsLoginItems, type RejectedMap } from "./room-host-auth.js";
import type { RoomSocket } from "./room.js";

/** One recently dropped host: its last label and when its socket left (epoch ms). */
export interface LostHostEntry {
  label: string;
  lost_at: number;
}

/** Recently dropped hosts by host id, saved with the rest of the room state. */
export type LostHostsMap = Record<string, LostHostEntry>;

/** The room's alarm storage, narrowed to the slot the reconnect re-arm uses. */
export interface ReconnectAlarm {
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number): Promise<void>;
}

const HOST_ID_PATTERN = /^[0-9a-f]{16}$/;

/** A stored lost-hosts map, or empty when the stored value is malformed. */
export function parseStoredLostHosts(value: unknown): LostHostsMap {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: LostHostsMap = {};
  for (const [hostId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!HOST_ID_PATTERN.test(hostId)) {
      continue;
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const label = record["label"];
    const lostAt = record["lost_at"];
    // A host may attach without a label; live items carry "" too, so the
    // stored drop keeps it rather than vanishing on the next load.
    if (typeof label !== "string" || label.length > 64) {
      continue;
    }
    if (typeof lostAt !== "number" || !Number.isFinite(lostAt) || lostAt <= 0) {
      continue;
    }
    out[hostId] = { label, lost_at: lostAt };
  }
  return out;
}

/**
 * Record a dropped host, dropping the oldest entry past the cap. Oldest
 * `lost_at` goes first, so a full map forgets the longest-gone host.
 */
export function recordLost(map: LostHostsMap, hostId: string, label: string, now: number): void {
  map[hostId] = { label, lost_at: now };
  const ids = Object.keys(map);
  if (ids.length <= MAX_HOSTS) {
    return;
  }
  const ordered = ids.sort((left, right) => (map[left]?.lost_at ?? 0) - (map[right]?.lost_at ?? 0));
  for (const id of ordered.slice(0, ordered.length - MAX_HOSTS)) {
    delete map[id];
  }
}

/** Forget a host id, true when an entry was there. */
export function clearLost(map: LostHostsMap, hostId: string): boolean {
  if (map[hostId] === undefined) {
    return false;
  }
  delete map[hostId];
  return true;
}

/**
 * A host socket that (re)connected clears the expired and reconnecting
 * flags for its id, true when either was there. One save covers both.
 */
export function noteHostAttach(rejected: RejectedMap, lostHosts: LostHostsMap, hostId: string): boolean {
  let changed = false;
  if (rejected[hostId] !== undefined) {
    delete rejected[hostId];
    changed = true;
  }
  if (clearLost(lostHosts, hostId)) {
    changed = true;
  }
  return changed;
}

/**
 * Note a gone host socket, recording the drop only when no other live
 * socket of the same id remains. True when the map changed and the room
 * should save.
 */
export function noteHostLost(
  sockets: RoomSocket[],
  lostHosts: LostHostsMap,
  attachment: RoomAttachment,
  now: number,
): boolean {
  const hostId = attachment.host_id;
  if (attachment.role !== "host" || hostId === undefined || hasHostId(sockets, hostId)) {
    return false;
  }
  recordLost(lostHosts, hostId, attachment.label ?? "", now);
  return true;
}

/**
 * The dropped hosts still inside the grace window as `reconnecting`
 * items, sorted by host id. Live ids and rejected ids are skipped: a
 * connected host is online, an expired one needs a fresh sign-in.
 * Entries past the window are never listed and are pruned in place.
 */
export function reconnectingItems(
  map: LostHostsMap,
  live: Set<string>,
  rejected: RejectedMap,
  now: number,
): HostItem[] {
  const items: HostItem[] = [];
  for (const [hostId, entry] of Object.entries(map)) {
    if (now - entry.lost_at >= RECONNECT_GRACE_MS) {
      delete map[hostId];
      continue;
    }
    if (live.has(hostId) || rejected[hostId] !== undefined) {
      continue;
    }
    items.push({ host_id: hostId, label: entry.label, state: "reconnecting" });
  }
  items.sort((left, right) => (left.host_id < right.host_id ? -1 : left.host_id > right.host_id ? 1 : 0));
  return items;
}

/**
 * When the oldest listed entry reaches the end of its grace window, or
 * null when no entry is still listed. The alarm wakes then for one last
 * push that drops it from the phones.
 */
export function nextReconnectAt(map: LostHostsMap, now: number): number | null {
  let next: number | null = null;
  for (const entry of Object.values(map)) {
    const at = entry.lost_at + RECONNECT_GRACE_MS;
    if (at <= now) {
      continue;
    }
    if (next === null || at < next) {
      next = at;
    }
  }
  return next;
}

/**
 * Point the alarm at the oldest entry's grace-window end, without
 * disturbing a nearer wakeup the alarm already armed: the session-expiry
 * re-arm wins ties, so sessions never slip past a reconnect push.
 */
export async function rearmForReconnect(
  storage: ReconnectAlarm,
  lostHosts: LostHostsMap,
  now: number,
): Promise<void> {
  const next = nextReconnectAt(lostHosts, now);
  if (next === null) {
    return;
  }
  const current = await storage.getAlarm();
  if (current === null || next < current) {
    await storage.setAlarm(next);
  }
}

/** How many distinct host ids are currently attached. */
export function hostCount(sockets: RoomSocket[]): number {
  const ids = new Set<string>();
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host" && attachment.host_id !== undefined) {
      ids.add(attachment.host_id);
    }
  }
  return ids.size;
}

/** True when a host socket holding `hostId` is attached. */
export function hasHostId(sockets: RoomSocket[], hostId: string): boolean {
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host" && attachment.host_id === hostId) {
      return true;
    }
  }
  return false;
}

/** Close the attached socket holding `hostId`, if any. */
export function closeHost(sockets: RoomSocket[], hostId: string): void {
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host" && attachment.host_id === hostId) {
      socket.close(4000, "replaced");
    }
  }
}

/** A live host's entry; `mcp: true` only when its socket synced MCP tokens. */
function hostItemOf(attachment: RoomAttachment): HostItem {
  const item: HostItem = { host_id: attachment.host_id ?? "", label: attachment.label ?? "" };
  return attachment.mcp === true ? { ...item, mcp: true } : item;
}

/**
 * Live hosts sorted by id, then reconnecting drops, then offline
 * rejections as `needs_login`. The lost map and clock default to empty
 * and now, so callers without drop state see the list they always saw.
 */
export function hostItemsOf(
  sockets: RoomSocket[],
  rejected: RejectedMap,
  lostHosts: LostHostsMap = {},
  now: number = Date.now(),
): HostItem[] {
  const items: HostItem[] = [];
  const live = new Set<string>();
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host" && attachment.host_id !== undefined) {
      items.push(hostItemOf(attachment));
      live.add(attachment.host_id);
    }
  }
  items.sort((left, right) => (left.host_id < right.host_id ? -1 : left.host_id > right.host_id ? 1 : 0));
  return [...items, ...reconnectingItems(lostHosts, live, rejected, now), ...needsLoginItems(rejected, live)];
}

/** The attached hosts sorted by id, without the offline rejections: the computers a consent may choose. */
export function liveHostsOf(sockets: RoomSocket[]): HostItem[] {
  const items: HostItem[] = [];
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host" && attachment.host_id !== undefined) {
      items.push({ host_id: attachment.host_id, label: attachment.label ?? "" });
    }
  }
  return items.sort((left, right) => (left.host_id < right.host_id ? -1 : left.host_id > right.host_id ? 1 : 0));
}

/** The host socket holding `hostId`, if one is attached. */
export function findHostSocket(sockets: RoomSocket[], hostId: string): RoomSocket | null {
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host" && attachment.host_id === hostId) {
      return socket;
    }
  }
  return null;
}
