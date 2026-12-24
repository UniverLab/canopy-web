// SPDX-License-Identifier: Apache-2.0
// The owner's notification centre: the frame handlers the router feeds, the
// bell in the header with its unread count, and the sheet the bell opens.
// Created by the entry point for the owner only; a host without the
// "notifications" feature keeps it cold (no bell, no requests).

import "./notification.css";
import { renderNotifBell } from "./chrome.js";
import {
  buildNotificationRead,
  buildNotificationsList,
  type NotificationItem,
  type NotificationPage,
  type NotificationPush,
  type NotificationsState,
} from "./notification-protocol.js";
import { NotificationSheet } from "./notification-sheet.js";
import { NotificationStore } from "./notification-store.js";
import type { NotificationFrames } from "./router.js";

export interface NotificationCentreDeps {
  send: (data: string) => boolean;
  reqId: () => string;
  /** Open what the item is about; false when its target is gone. */
  openItem: (item: NotificationItem) => boolean;
}

export class NotificationCentre implements NotificationFrames {
  readonly store = new NotificationStore();
  private readonly sheet: NotificationSheet;
  private readonly deps: NotificationCentreDeps;
  private enabled = false;
  private root: HTMLElement | null = null;
  private pendingRead: string | null = null;

  constructor(deps: NotificationCentreDeps) {
    this.deps = deps;
    this.sheet = new NotificationSheet(this.store, {
      send: deps.send,
      reqId: deps.reqId,
      openItem: deps.openItem,
    });
    this.store.subscribe(() => this.paintBell());
  }

  /** The header's bell state: null hides it (feature absent). */
  bell(): { count: number } | null {
    return this.enabled ? { count: this.store.unread() } : null;
  }

  /** Mount the bell's click on the header the shell just painted. */
  wire(root: HTMLElement): void {
    this.root = root;
    this.paintBell();
  }

  handleHello(features: string[]): void {
    this.enabled = features.includes("notifications");
    this.store.reset();
    this.paintBell();
    if (this.enabled) {
      this.deps.send(buildNotificationsList(this.deps.reqId()));
    }
  }

  handlePage(page: NotificationPage): void {
    this.store.setPage(page);
    // The page answers the list asked for by a phone tap: its row is read
    // now. A page that does not hold it keeps the mark armed for the next.
    this.flushFileRead();
  }

  handlePush(push: NotificationPush): void {
    this.store.upsert(push);
    this.flushFileRead();
  }

  /** A phone tap on a file_received push: its row is marked read once the list holds it. */
  markFileRead(fileId: string): void {
    this.pendingRead = fileId;
    this.flushFileRead();
  }

  private flushFileRead(): void {
    const fileId = this.pendingRead;
    if (fileId === null) {
      return;
    }
    const item = this.store.list().find((row) => row.file_id === fileId && row.read_at === null);
    if (item === undefined) {
      return;
    }
    this.pendingRead = null;
    this.deps.send(buildNotificationRead(this.deps.reqId(), item.id));
  }

  handleState(state: NotificationsState): void {
    this.store.applyState(state);
  }

  /**
   * Patch the bell in place, so a live change never repaints the screen the
   * person is reading: the badge follows the count, the bell appears or goes.
   */
  private paintBell(): void {
    const header = this.root?.querySelector<HTMLElement>(".topbar-inner");
    if (!header) {
      return;
    }
    const current = header.querySelector("#notif-bell");
    const bell = this.bell();
    if (bell === null) {
      current?.remove();
      return;
    }
    const markup = renderNotifBell(bell.count);
    if (current) {
      current.outerHTML = markup;
    } else {
      // The bell sits before the host chip, as the header lays it out.
      const host = header.querySelector(".host");
      if (host) {
        host.insertAdjacentHTML("beforebegin", markup);
      } else {
        header.insertAdjacentHTML("beforeend", markup);
      }
    }
    header.querySelector("#notif-bell")?.addEventListener("click", () => {
      if (this.root !== null) {
        this.sheet.open(this.root);
      }
    });
  }
}
