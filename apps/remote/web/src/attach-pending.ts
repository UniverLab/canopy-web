// SPDX-License-Identifier: Apache-2.0
// The one path that writes an attachment into a session. An upload finished
// in the session pane, or a file chosen from the Files pane, is queued under
// the session it belongs to. The text is written once, in the order queued,
// and only while that same session's terminal is attached. Pure module: no
// DOM; the terminal and the shelf reach it through the injected write.

import { attachmentTextFor } from "./upload.js";

/** What the attach rule reads about the session route and the store. */
export interface AttachTarget {
  /** The session the route shows, or null on other routes. */
  openId: string | null;
  isGuest: boolean;
  /** True once the route has attached the open session's terminal. */
  attached: boolean;
  /** The session's status, or null when the session is not in the list. */
  status: (sessionId: string) => string | null;
}

export interface PendingAttachment {
  /** The shelf task id (session uploads) or the shelf file id (viewer). */
  id: string;
  path: string;
  /** The file's mime, or null when the path did not come from the host. */
  mime: string | null;
}

/** The chip may be offered: the session is open, not a guest's, not ended. */
export function canOffer(target: AttachTarget, sessionId: string): boolean {
  if (target.openId !== sessionId || target.isGuest) {
    return false;
  }
  const status = target.status(sessionId);
  return status !== null && status !== "exited";
}

/** Text may be written now: the session can be offered and is attached. */
export function canType(target: AttachTarget, sessionId: string): boolean {
  return canOffer(target, sessionId) && target.attached;
}

export interface AttachPendingDeps {
  target: () => AttachTarget;
  /** Types one attachment (text ends with a space) and marks its file taken. */
  write: (text: string, id: string) => void;
}

export class AttachPending {
  private readonly deps: AttachPendingDeps;
  private readonly bySession = new Map<string, PendingAttachment[]>();
  /**
   * Ids a flush is writing right now. Taking one repaints the tray, which
   * re-offers the session's other done uploads; without this guard they
   * would queue again and be typed a second time.
   */
  private readonly writing = new Set<string>();
  /** Host paths a flush is writing right now, scoped by session. */
  private readonly writingPaths = new Map<string, Set<string>>();

  constructor(deps: AttachPendingDeps) {
    this.deps = deps;
  }

  /** True while the session can be offered an attachment (see canOffer). */
  offers(sessionId: string): boolean {
    const target = this.deps.target();
    if (target.status(sessionId) === "exited") {
      this.bySession.delete(sessionId);
    }
    return canOffer(target, sessionId);
  }

  /**
   * Queue one attachment for a session. Idempotent by id; a second id
   * for the same host path in the same session adds nothing while both
   * entries are host-pathed (including while the first is being written).
   * Entries without a host path keep the id-only rule, so today's behavior
   * is untouched for them.
   */
  queue(sessionId: string, id: string, path: string, mime: string | null = null): void {
    if (this.writing.has(id) || this.has(id)) {
      return;
    }
    if (mime !== null) {
      if (this.writingPaths.get(sessionId)?.has(path) === true) {
        return;
      }
      const list = this.bySession.get(sessionId) ?? [];
      if (list.some((entry) => entry.mime !== null && entry.path === path)) {
        return;
      }
    }
    const list = this.bySession.get(sessionId) ?? [];
    list.push({ id, path, mime });
    this.bySession.set(sessionId, list);
  }

  has(id: string): boolean {
    for (const list of this.bySession.values()) {
      if (list.some((entry) => entry.id === id)) {
        return true;
      }
    }
    return false;
  }

  /** The session's waiting attachments, in the order they were queued. */
  list(sessionId: string): PendingAttachment[] {
    return [...(this.bySession.get(sessionId) ?? [])];
  }

  /**
   * Write the session's waiting attachments, once each, in order. Nothing
   * is written unless that session is the attached one; the entries leave
   * the queue before they are typed.
   */
  flush(sessionId: string): void {
    const target = this.deps.target();
    if (target.status(sessionId) === "exited") {
      this.bySession.delete(sessionId);
      return;
    }
    if (!canType(target, sessionId)) {
      return;
    }
    const entries = this.bySession.get(sessionId);
    if (entries === undefined || entries.length === 0) {
      return;
    }
    this.bySession.delete(sessionId);
    let activePaths = this.writingPaths.get(sessionId);
    const addedPaths: string[] = [];
    for (const entry of entries) {
      this.writing.add(entry.id);
      if (entry.mime !== null) {
        if (activePaths === undefined) {
          activePaths = new Set<string>();
          this.writingPaths.set(sessionId, activePaths);
        }
        if (!activePaths.has(entry.path)) {
          activePaths.add(entry.path);
          addedPaths.push(entry.path);
        }
      }
    }
    try {
      const writtenPaths = new Set<string>();
      for (const entry of entries) {
        if (entry.mime !== null && writtenPaths.has(entry.path)) {
          continue;
        }
        if (entry.mime !== null) {
          writtenPaths.add(entry.path);
        }
        this.deps.write(attachmentTextFor(entry.path, entry.mime), entry.id);
      }
    } finally {
      for (const entry of entries) {
        this.writing.delete(entry.id);
      }
      if (activePaths !== undefined) {
        for (const path of addedPaths) {
          activePaths.delete(path);
        }
        if (activePaths.size === 0) {
          this.writingPaths.delete(sessionId);
        }
      }
    }
  }
}
