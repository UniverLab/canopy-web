// SPDX-License-Identifier: Apache-2.0
// The "Notifications" sheet: the kept notifications newest first under day
// headings, unread rows marked by more than colour, more rows loaded when
// the list reaches its end, and "Mark all as read". A tap marks its row
// read and opens what it is about; a row whose target is gone says so and
// opens nothing. The store owns the data; this module paints and wires it.

import "./sr-only.css";
import { icon, type RemoteIconName } from "./icons-dom.js";
import {
  buildNotificationRead,
  buildNotificationsList,
  buildNotificationsReadAll,
  type NotificationItem,
  type NotificationKind,
} from "./notification-protocol.js";
import type { NotificationStore } from "./notification-store.js";
import { Sheet, esc } from "./sheet.js";

/** The icon each kind wears in the list. */
const KIND_ICON: Record<NotificationKind, RemoteIconName> = {
  graph_completed: "check",
  graph_failed: "triangleAlert",
  graph_blocked: "pause",
  graph_approval: "circleDot",
  file_received: "paperclip",
  agent_message: "bot",
};

export const GONE_MESSAGE = "No longer available";
export const EMPTY_MESSAGE = "No notifications yet";

export interface NotificationSheetCallbacks {
  /** Send one frame to the host. */
  send: (data: string) => boolean;
  /** Next request id. */
  reqId: () => string;
  /**
   * Open what the item is about. Returns false when the graph, session or
   * file no longer exists; nothing opens then.
   */
  openItem: (item: NotificationItem) => boolean;
}

/** The day heading of a timestamp: "Today", "Yesterday", or the date. */
export function dayHeading(at: number, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  const startOf = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOf(today) - startOf(day)) / 86_400_000);
  if (dayDiff === 0) {
    return "Today";
  }
  if (dayDiff === 1) {
    return "Yesterday";
  }
  return day.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** One row: the kind's icon, title, body, time, and an unread mark that is not colour alone. */
export function renderNotificationRow(item: NotificationItem, gone: boolean): string {
  const unread = item.read_at === null;
  const unreadMark = unread
    ? `<span class="notif-dot" aria-hidden="true"></span><span class="sr-only">unread</span>`
    : "";
  const goneNote = gone ? `<p class="notif-gone" role="status">${GONE_MESSAGE}</p>` : "";
  return (
    `<li class="notif-item">` +
    `<button type="button" class="notif-row${unread ? " is-unread" : ""}" data-notif-id="${esc(item.id)}">` +
    `<span class="notif-icon" aria-hidden="true">${icon(KIND_ICON[item.kind])}</span>` +
    `<span class="notif-text">` +
    `<span class="notif-title">${esc(item.title)}</span>` +
    `<span class="notif-body">${esc(item.body)}</span>` +
    `</span>` +
    `<span class="notif-time">${unreadMark}${esc(timeLabel(item.created_at))}</span>` +
    `</button>` +
    goneNote +
    `</li>`
  );
}

/** The list grouped under its day headings, in the order the store holds. */
export function renderNotificationGroups(items: readonly NotificationItem[], gone: ReadonlySet<string>, now: number): string {
  const parts: string[] = [];
  let heading: string | null = null;
  for (const item of items) {
    const next = dayHeading(item.created_at, now);
    if (next !== heading) {
      if (heading !== null) {
        parts.push("</ul>");
      }
      heading = next;
      parts.push(`<h3 class="notif-day">${esc(next)}</h3><ul class="notif-list">`);
    }
    parts.push(renderNotificationRow(item, gone.has(item.id)));
  }
  if (heading !== null) {
    parts.push("</ul>");
  }
  return parts.join("");
}

export class NotificationSheet {
  private readonly sheet: Sheet;
  private readonly store: NotificationStore;
  private readonly callbacks: NotificationSheetCallbacks;
  private body: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private endObserver: IntersectionObserver | null = null;
  private readonly gone = new Set<string>();
  private requested = false;

  constructor(store: NotificationStore, callbacks: NotificationSheetCallbacks) {
    this.store = store;
    this.callbacks = callbacks;
    this.sheet = new Sheet({ kind: "notifications", title: "Notifications" }, () => this.close());
  }

  get isOpen(): boolean {
    return this.sheet.isOpen;
  }

  open(parent: HTMLElement): void {
    if (this.sheet.isOpen) {
      return;
    }
    this.gone.clear();
    this.body = this.sheet.mount(parent);
    this.body.addEventListener("click", (ev) => this.onClick(ev));
    // A store change is a reply: the page asked for is in, so another may go out.
    this.unsubscribe = this.store.subscribe(() => {
      this.requested = false;
      this.render();
    });
    this.requested = false;
    this.render();
    if (!this.store.hasListed()) {
      this.requestPage(null);
    }
  }

  close(): void {
    this.endObserver?.disconnect();
    this.endObserver = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.body = null;
    this.requested = false;
    this.sheet.close();
  }

  /** Repaint from the store; the list keeps its place because only the content changes. */
  render(): void {
    if (this.body === null) {
      return;
    }
    const now = Date.now();
    const items = this.store.list();
    const header = this.header();
    const list =
      items.length === 0
        ? this.store.hasListed()
          ? `<p class="notif-empty">${EMPTY_MESSAGE}</p>`
          : ""
        : renderNotificationGroups(items, this.gone, now);
    const more = this.store.more()
      ? `<button type="button" class="notif-more" id="notif-more" data-sentinel="true">Load more</button>`
      : "";
    this.body.innerHTML = `${header}${list}${more}`;
    this.observeEnd();
  }

  private header(): string {
    const unread = this.store.unread();
    const disabled = unread === 0 ? " disabled" : "";
    return (
      `<p class="notif-summary">${unread === 0 ? "All read" : `${unread} unread`}</p>` +
      `<button type="button" id="notif-read-all" class="notif-read-all"${disabled}>Mark all as read</button>`
    );
  }

  private observeEnd(): void {
    this.endObserver?.disconnect();
    this.endObserver = null;
    const sentinel = this.body?.querySelector<HTMLElement>("[data-sentinel]");
    if (!sentinel || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        if (this.endObserver === observer) {
          this.endObserver = null;
        }
        this.requestPage(this.store.list().at(-1)?.id ?? null);
      }
    });
    this.endObserver = observer;
    observer.observe(sentinel);
  }

  private requestPage(before: string | null): void {
    if (this.requested) {
      return;
    }
    this.requested = true;
    const frame = before === null
      ? buildNotificationsList(this.callbacks.reqId())
      : buildNotificationsList(this.callbacks.reqId(), before);
    this.callbacks.send(frame);
  }

  private onClick(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest("#notif-read-all")) {
      this.callbacks.send(buildNotificationsReadAll(this.callbacks.reqId()));
      return;
    }
    if (target.closest("#notif-more")) {
      this.requestPage(this.store.list().at(-1)?.id ?? null);
      return;
    }
    const row = target.closest<HTMLElement>("[data-notif-id]");
    if (row) {
      this.openRow(row.dataset.notifId ?? "");
    }
  }

  private openRow(id: string): void {
    const item = this.store.list().find((candidate) => candidate.id === id);
    if (item === undefined) {
      return;
    }
    if (item.read_at === null) {
      this.callbacks.send(buildNotificationRead(this.callbacks.reqId(), id));
    }
    if (this.callbacks.openItem(item)) {
      this.close();
      return;
    }
    // The target is gone: the row says so, nothing opens, and it is read.
    this.gone.add(id);
    this.render();
  }
}
