// SPDX-License-Identifier: Apache-2.0
// The notification centre's state: the kept notifications in the host's
// order (newest first), the unread count, and whether more pages remain.
// Pages append, a live notification lands at the top, a read change
// marks rows in place, and a reconnection resets everything so the list
// is read again. Pure state with subscribers; no DOM, no network.

import type {
  NotificationItem,
  NotificationPage,
  NotificationPush,
  NotificationsState,
} from "./notification-protocol.js";

export class NotificationStore {
  private items: NotificationItem[] = [];
  private known = new Set<string>();
  private unreadCount = 0;
  private hasMore = false;
  private loaded = false;
  private listeners = new Set<() => void>();

  /** Every kept notification, newest first, in the order the host sent. */
  list(): readonly NotificationItem[] {
    return this.items;
  }

  unread(): number {
    return this.unreadCount;
  }

  more(): boolean {
    return this.hasMore;
  }

  /** True once a first page has been read since the last reset. */
  hasListed(): boolean {
    return this.loaded;
  }

  /** Subscribe to every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Append a page, skipping any id already held; the host's order is kept. */
  setPage(page: NotificationPage): void {
    for (const item of page.items) {
      if (this.known.has(item.id)) {
        continue;
      }
      this.known.add(item.id);
      this.items.push(item);
    }
    this.unreadCount = page.unread;
    this.hasMore = page.more;
    this.loaded = true;
    this.emit();
  }

  /** A notification raised or read: a new one lands in host order, a known one is replaced in place. */
  upsert(push: NotificationPush): void {
    const index = this.items.findIndex((item) => item.id === push.item.id);
    if (index === -1) {
      // Host order is created_at then id, both descending: a live frame
      // for an item the pages have not reached still lands in place.
      const at = this.items.findIndex(
        (item) =>
          item.created_at < push.item.created_at ||
          (item.created_at === push.item.created_at && Number(item.id) < Number(push.item.id)),
      );
      if (at === -1) {
        this.items.push(push.item);
      } else {
        this.items.splice(at, 0, push.item);
      }
      this.known.add(push.item.id);
    } else {
      this.items[index] = push.item;
    }
    this.unreadCount = push.unread;
    this.emit();
  }

  /** Rows read on the host: each listed id gets a read time, or every row when `all`. */
  applyState(state: NotificationsState): void {
    const readAt = Date.now();
    const ids = new Set(state.ids);
    this.items = this.items.map((item) => {
      if (item.read_at !== null) {
        return item;
      }
      return state.all || ids.has(item.id) ? { ...item, read_at: readAt } : item;
    });
    this.unreadCount = state.unread;
    this.emit();
  }

  /** A reconnection: the list and the count are read again from the host. */
  reset(): void {
    this.items = [];
    this.known = new Set<string>();
    this.unreadCount = 0;
    this.hasMore = false;
    this.loaded = false;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
