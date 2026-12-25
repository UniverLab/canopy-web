// SPDX-License-Identifier: Apache-2.0
/**
 * Host-socket queries for the room: counting distinct host ids, testing one
 * id's presence, and closing the socket holding an id. Pure over the socket
 * list, so the room passes what it already holds and keeps no extra state.
 */
import type { HostItem, RoomAttachment } from "./protocol.js";
import { needsLoginItems, type RejectedMap } from "./room-host-auth.js";
import type { RoomSocket } from "./room.js";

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

/** Live hosts sorted by id, then offline rejections as `needs_login`. */
export function hostItemsOf(sockets: RoomSocket[], rejected: RejectedMap): HostItem[] {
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
  return [...items, ...needsLoginItems(rejected, live)];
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
