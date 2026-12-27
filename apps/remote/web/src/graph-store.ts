// SPDX-License-Identifier: Apache-2.0
// The graph store: the Graphs tab's list and the open graph view's
// summary, drawing document and live state, plus the three frames out
// (`graphs`, `graph_watch`, `graph_unwatch`). The shell subscribes to
// render, the frame router pushes into it, and both entry points drive
// watch/unwatch — the same shape the shelf controller uses.

import { buildGraphs, buildGraphUnwatch, buildGraphWatch, newReqId } from "./protocol.js";
import type { GraphState, GraphSummary, GraphWatchReply } from "./protocol.js";
import type { GraphCache, GraphCacheScope } from "./graph-cache.js";

export interface GraphStoreDeps {
  /** False when the frame could not be sent (no connection yet). */
  send: (data: string) => boolean;
  /** Called on every list reply, before the list's listeners run. */
  onListReply?: () => void;
  /** Called when the store resets (leaving the host or pairing again). */
  onReset?: () => void;
  /** The stored copy; without a scope (a guest) nothing is read or written. */
  cache?: GraphCache;
}

export class GraphStore {
  private readonly send: (data: string) => boolean;
  private readonly onListReply: (() => void) | undefined;
  private readonly onReset: (() => void) | undefined;
  private readonly cache: GraphCache | undefined;
  private readonly listeners = new Set<() => void>();
  private items: GraphSummary[] = [];
  /** True once a list reply has arrived since the last reset. */
  private listed = false;
  /** Whose stored copy this store reads and writes, or null for none. */
  private scope: GraphCacheScope | null = null;
  /** The stored list, painted until the first live reply of the connection. */
  private cachedItems: GraphSummary[] | null = null;
  /** Bumped on reset and scope change: a late cache read is then dropped. */
  private epoch = 0;
  /** False from a watch until its `graph` reply; the held drawing is last time's. */
  private confirmed = false;
  /** The graph being watched right now, or null when nothing is watched. */
  private watching: string | null = null;
  /** The graph the summary/state belong to, so a new id starts clean. */
  private open: string | null = null;
  private summary: GraphSummary | null = null;
  private doc: unknown = null;
  private state: GraphState | null = null;
  private receivedAt: number | null = null;
  /** The latest watch's req: an error carrying it failed this watch. */
  private watchReq: string | null = null;
  /** The latest watch's failure, cleared by the next watch or reply. */
  private watchErrorMessage: string | null = null;

  constructor(deps: GraphStoreDeps) {
    this.send = deps.send;
    this.onListReply = deps.onListReply;
    this.onReset = deps.onReset;
    this.cache = deps.cache;
  }

  /**
   * The user and host this store belongs to, from now on. Naming one loads
   * the stored list; null (a guest, or signed out) reads and writes nothing.
   */
  setScope(scope: GraphCacheScope | null): void {
    this.scope = scope;
    this.epoch += 1;
    this.cachedItems = null;
    void this.loadCachedList();
  }

  /** The stored list paints while no live list has arrived this connection. */
  private async loadCachedList(): Promise<void> {
    const scope = this.scope;
    if (scope === null || this.cache === undefined) {
      return;
    }
    const epoch = this.epoch;
    const items = await this.cache.readList(scope);
    if (epoch !== this.epoch || this.listed || items === null) {
      return;
    }
    this.cachedItems = items;
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  // --- outbound -------------------------------------------------------

  /** Ask for the list; false when the link is down. */
  requestList(): boolean {
    return this.send(buildGraphs(newReqId()));
  }

  /**
   * Watch a graph. A fresh id starts from its live row (or the stored one)
   * and the stored drawing; the same id keeps what it holds, unconfirmed
   * until its `graph` reply. A graph held nowhere starts clean.
   */
  watch(id: string): boolean {
    if (id !== this.open) {
      this.open = id;
      this.summary = this.liveRow(id);
      this.doc = null;
      this.state = null;
      this.receivedAt = null;
      void this.loadCachedGraph(id);
    }
    this.confirmed = false;
    if (this.scope !== null) {
      void this.cache?.touch(this.scope, id);
    }
    this.watching = id;
    const req = newReqId();
    this.watchReq = req;
    this.watchErrorMessage = null;
    return this.send(buildGraphWatch(req, id));
  }

  /** The live list's row for a graph, once the list arrived this connection. */
  private liveRow(id: string): GraphSummary | null {
    if (!this.listed) {
      return null;
    }
    const row = this.items.find((item) => item.id === id);
    return row === undefined ? null : { ...row };
  }

  /** Paints a graph's stored row and drawing while its reply is out. */
  private async loadCachedGraph(id: string): Promise<void> {
    const scope = this.scope;
    if (scope === null || this.cache === undefined) {
      return;
    }
    const epoch = this.epoch;
    const cached = await this.cache.readGraph(scope, id);
    if (epoch !== this.epoch || this.open !== id || this.confirmed || cached === null) {
      return;
    }
    this.summary = this.summary ?? cached.row;
    this.doc = this.doc ?? cached.doc;
    this.notify();
  }

  /** Stop watching; the last state stays for the next watch or reconnect. */
  unwatch(): boolean {
    const id = this.watching;
    this.watching = null;
    return id === null ? true : this.send(buildGraphUnwatch(id));
  }

  /** Re-send the watch after a reconnect, only while a watch is open. */
  rewatch(): boolean {
    if (this.watching === null) {
      return true;
    }
    const req = newReqId();
    this.watchReq = req;
    this.watchErrorMessage = null;
    // The held drawing is unconfirmed again until this watch's reply.
    this.confirmed = false;
    return this.send(buildGraphWatch(req, this.watching));
  }

  watchedId(): string | null {
    return this.watching;
  }

  /** The latest watch's failure message, or null while it stands. */
  watchError(): string | null {
    return this.watchErrorMessage;
  }

  // --- inbound --------------------------------------------------------

  handleGraphs(items: GraphSummary[]): void {
    this.onListReply?.();
    this.items = items;
    this.listed = true;
    this.cachedItems = null;
    if (this.scope !== null) {
      void this.cache?.putList(this.scope, items);
    }
    this.notify();
  }

  /**
   * True when the error failed this watch: its req is the latest watch's.
   * The router stays dumb — the store claims its own errors, like the
   * shelf fetcher does for its transfers.
   */
  handleWatchError(message: string, req: string | null): boolean {
    if (req === null || req !== this.watchReq) {
      return false;
    }
    this.watchErrorMessage = message;
    this.notify();
    return true;
  }

  handleGraph(reply: GraphWatchReply): void {
    if (this.open !== null && reply.summary.id !== this.open) {
      return;
    }
    this.watchErrorMessage = null;
    this.summary = reply.summary;
    this.doc = reply.doc;
    this.confirmed = true;
    if (this.scope !== null) {
      void this.cache?.putGraph(this.scope, reply.summary.id, reply.summary, reply.doc);
    }
    // The reply carries the first live state: apply it exactly like a
    // push, so the view paints without waiting for the next one.
    this.state = reply.state;
    this.receivedAt = Date.now();
    this.syncListStatus(reply.summary.id, reply.summary.status, reply.summary.blocked, reply.summary.updated_at);
    this.notify();
  }

  handleGraphState(state: GraphState): void {
    this.state = state;
    this.receivedAt = Date.now();
    // The push names no graph (one watch per view): it belongs to the
    // open one, so its list row follows the status live — the tab
    // re-sorts on the notify below, with no new list request.
    const id = this.open ?? this.watching;
    if (id !== null) {
      this.syncListStatus(id, state.status, state.blocked, state.updated_at);
    }
    this.notify();
  }

  /**
   * Follow a row's live status: the tab re-sorts on notify, so the
   * order tracks pushes with no new list request. Rows the list never
   * carried stay out — only the list reply adds rows.
   */
  private syncListStatus(id: string, status: string, blocked: boolean, updatedAt: number): void {
    const item = this.items.find((row) => row.id === id);
    if (item === undefined) {
      return;
    }
    item.status = status;
    item.blocked = blocked;
    item.updated_at = updatedAt;
  }

  /** Leaving the host or pairing again: nothing of its graphs stays. */
  reset(): void {
    this.items = [];
    this.listed = false;
    this.cachedItems = null;
    this.epoch += 1;
    this.confirmed = false;
    this.watching = null;
    this.open = null;
    this.summary = null;
    this.doc = null;
    this.state = null;
    this.receivedAt = null;
    this.watchReq = null;
    this.watchErrorMessage = null;
    this.notify();
    this.onReset?.();
    void this.loadCachedList();
  }

  // --- reads ----------------------------------------------------------

  /**
   * The Graphs tab order: running rows first, then the rest in the
   * order they have today (by name). Stable inside each group, so a
   * row joins or leaves the running group without disturbing the rest.
   */
  list(): GraphSummary[] {
    const rank = (row: GraphSummary): number => (row.status === "running" ? 0 : 1);
    const rows = this.listed ? this.items : (this.cachedItems ?? []);
    return [...rows].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  /** Whether a live list reply has arrived since the last reset. */
  hasListed(): boolean {
    return this.listed;
  }

  /** Whether the stored list is painting while no live list has arrived. */
  hasCachedList(): boolean {
    return !this.listed && this.cachedItems !== null;
  }

  /** Whether the open graph's drawing was confirmed by its `graph` reply. */
  isConfirmed(): boolean {
    return this.confirmed;
  }

  currentSummary(): GraphSummary | null {
    return this.summary;
  }

  currentDoc(): unknown {
    return this.doc;
  }

  currentState(): GraphState | null {
    return this.state;
  }

  /** When the last state arrived locally (epoch ms), or null yet. */
  lastReceivedAt(): number | null {
    return this.receivedAt;
  }
}
