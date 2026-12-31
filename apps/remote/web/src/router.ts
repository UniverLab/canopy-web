// SPDX-License-Identifier: Apache-2.0
// Frame routing between the data channel and the session shell: joined
// snapshots mount and feed the terminal, every other protocol frame goes
// to the session store, the open session, the catalog cache, or a sheet.
// Extracted from the entry point so tests pin the exact wiring the app
// uses; main.ts and the fake host both route through here.

import type { CatalogStore } from "./catalog.js";
import type { PushPrefsReply } from "./push-protocol.js";
import type { JoinedSnapshot } from "./channel.js";
import { parseDirList } from "./dir-protocol.js";
import type { DirList } from "./dir-protocol.js";
import { sanitizeRemoteError } from "./errors.js";
import type { GraphStore } from "./graph-store.js";
import { parseHostMetrics } from "./metrics.js";
import type { MetricsStore } from "./metrics-store.js";
import {
  parseNotificationPage,
  parseNotificationPush,
  parseNotificationsState,
} from "./notification-protocol.js";
import type {
  NotificationPage,
  NotificationPush,
  NotificationsState,
} from "./notification-protocol.js";
import {
  parseCatalog,
  parseComposed,
  parseError,
  parseExited,
  parseFilePart,
  parseForbidden,
  parseGraph,
  parseGraphState,
  parseGraphs,
  parseHello,
  parseOk,
  parseOut,
  parsePushKey,
  parsePushPrefs,
  parseResized,
  parseResumable,
  parseScheduled,
  parseScheduledList,
  parseSessionAdded,
  parseSessionRemoved,
  parseSessions,
  parseShelf,
  parseShelfAdded,
  parseShelfRemoved,
  parseSpawned,
  parseTranscribed,
} from "./protocol.js";
import type { ResumableSession, ScheduledItem } from "./protocol.js";
import { parseQuickPrompts } from "./protocol-quick.js";
import type { QuickPrompt } from "./protocol-quick.js";
import type { SessionController } from "./session.js";
import type { ShelfFrames } from "./shelf-controller.js";
import type { SessionStore } from "./sessions.js";
import { parseShelfPutAck, parseShelfPutReady } from "./upload.js";

export interface FrameRouter {
  handleSnapshot: (snapshot: JoinedSnapshot) => void;
  handleFrame: (frame: unknown) => void;
}

/**
 * The slice of the shell the router paints: the full Shell satisfies it,
 * and so does the guest view's stub, which owns no sheets.
 */
export interface RouterShell {
  ensureTerminal: (id: string, cols: number, rows: number) => void;
  /** The open session's PTY size changed on the host (a `resized` frame). */
  sessionResized?: (id: string, cols: number, rows: number) => void;
  sheetSpawned: (req: string, id: string) => void;
  sheetComposed: (req: string, text: string) => void;
  /** A `transcribed` reply to a dictation request; absent on the guest view. */
  sheetTranscribed?: (req: string, text: string) => void;
  sheetScheduled: (req: string, item: ScheduledItem) => void;
  sheetScheduledList: (req: string, items: ScheduledItem[]) => void;
  sheetQuickPrompts?: (req: string, items: QuickPrompt[]) => void;
  sheetOk: (req: string) => void;
  sheetError: (message: string, req: string | null, code: string) => void;
  /** The open session was removed on the host; absent on the guest view. */
  sessionRemoved?: (id: string) => void;
  /** A kill{req} error; true when the session view consumed it. */
  killError?: (req: string | null, message: string) => boolean;
  /** The host greets: the graph view's pause/continue gate. */
  graphHello?: (features: string[]) => void;
  /** The host greets: the Web tab follows the tunnel feature. */
  webHello?: (features: string[]) => void;
  /** The host greets: the New dialog's Resume offer follows the feature. */
  resumeHello?: (features: string[]) => void;
  /** The host's recorded conversations answered resumable_list. */
  resumeList?: (sessions: ResumableSession[]) => void;
  /** The host greets: the New dialog's folder picker follows dir_list. */
  dirHello?: (features: string[]) => void;
  /** The host greets: the push row follows the push feature. */
  pushHello?: (features: string[]) => void;
  /** A dir_list reply for the open folder picker. */
  dirList?: (list: DirList) => void;
  /** A graph_control ok; true when the graph route consumed it. */
  graphControlOk?: (req: string) => boolean;
  /** A graph_control error; true when the graph route consumed it. */
  graphControlError?: (req: string | null, message: string) => boolean;
}

/**
 * The notification centre's slice of the frame flow. Created only for the
 * owner (the host refuses guests on its own); absent elsewhere.
 */
export interface NotificationFrames {
  /** The greeting: a host without "notifications" keeps the centre cold. */
  handleHello: (features: string[]) => void;
  /** A notifications page answering a list request. */
  handlePage: (page: NotificationPage) => void;
  /** A notification raised or read on the host. */
  handlePush: (push: NotificationPush) => void;
  /** Rows read on the host, one or all. */
  handleState: (state: NotificationsState) => void;
}

/**
 * The tunnel screen's slice of the frame flow; absent on the guest view
 * (which never mounts the screen) and in most tests. Consumes the
 * tunnel_list, the fetch answers and the req errors of its own
 * round-trips; anything else falls through to the generic error below.
 */
export interface TunnelFrames {
  handleFrame: (frame: unknown) => boolean;
}

/** The push controller's slice of the frame flow; absent without a host. */
export interface PushFrames {
  /** A push_key reply; true when it answered a pending key request. */
  handleKey: (reply: { req: string; key: string }) => boolean;
  /** An ok; true when it answered a pending subscribe or unsubscribe. */
  handleOk: (req: string) => boolean;
  /** An error; true when it failed a pending subscribe or unsubscribe. */
  handleError: (req: string | null, message: string) => boolean;
  /** A push_prefs answer: the per-kind switches' load or save. */
  handlePrefs: (reply: PushPrefsReply) => void;
}

export interface FrameRouterDeps {
  store: SessionStore;
  controller: SessionController;
  shell: RouterShell;
  catalog: CatalogStore;
  /** The session shelf; absent in tests that do not exercise it. */
  shelf?: ShelfFrames;
  /** The watched graphs; absent in tests that do not exercise them. */
  graphs?: GraphStore;
  /** The host metrics; absent in tests that do not exercise them. */
  metrics?: MetricsStore;
  /** The push control; absent in tests that do not exercise it. */
  push?: PushFrames;
  /** The tunnel screen; absent on the guest view and in most tests. */
  tunnel?: TunnelFrames;
  /** The notification centre; absent on the guest view and in most tests. */
  notifications?: NotificationFrames;
  /** A denied guest attach; absent outside the guest view. */
  onForbidden?: (id: string | null) => void;
}

export function createFrameRouter(deps: FrameRouterDeps): FrameRouter {
  const { store, controller, shell, catalog, shelf, graphs, metrics, push, tunnel, notifications, onForbidden } = deps;

  function handleSnapshot(snapshot: JoinedSnapshot): void {
    shell.ensureTerminal(snapshot.id, snapshot.cols, snapshot.rows);
    controller.handleSnapshot(snapshot);
  }

  function handleFrame(frame: unknown): void {
    const sessions = parseSessions(frame);
    if (sessions) {
      store.replace(sessions);
      return;
    }
    const added = parseSessionAdded(frame);
    if (added) {
      store.add(added);
      return;
    }
    const removed = parseSessionRemoved(frame);
    if (removed !== null) {
      store.remove(removed);
      if (removed === controller.sessionId) {
        shell.sessionRemoved?.(removed);
      }
      return;
    }
    const exited = parseExited(frame);
    if (exited) {
      store.markExited(exited.id, exited.code);
      controller.handleExited(exited.id, exited.code);
      return;
    }
    // The notification centre: a page, a live notification and a read
    // change. Each is additive; a host without the feature sends none.
    const notePage = parseNotificationPage(frame);
    if (notePage !== null) {
      notifications?.handlePage(notePage);
      return;
    }
    const notePush = parseNotificationPush(frame);
    if (notePush !== null) {
      notifications?.handlePush(notePush);
      return;
    }
    const noteState = parseNotificationsState(frame);
    if (noteState !== null) {
      notifications?.handleState(noteState);
      return;
    }
    const out = parseOut(frame);
    if (out) {
      controller.handleOut(out);
      return;
    }
    // Only the attached session's size matters; any other is dropped.
    const resized = parseResized(frame);
    if (resized) {
      if (controller.sessionId === resized.id) {
        shell.sessionResized?.(resized.id, resized.cols, resized.rows);
      }
      return;
    }
    // Graph watching: the list, the watch reply (summary + drawing) and
    // the live-state pushes. Each parser is additive, so a host that
    // sends none of them changes nothing.
    const graphsList = parseGraphs(frame);
    if (graphsList) {
      graphs?.handleGraphs(graphsList);
      return;
    }
    const graphReply = parseGraph(frame);
    if (graphReply) {
      graphs?.handleGraph(graphReply);
      return;
    }
    const graphState = parseGraphState(frame);
    if (graphState) {
      graphs?.handleGraphState(graphState);
      return;
    }
    // The phone tunnel: the list, the fetch answers, the close notice and
    // the plain error of a refused round-trip. The screen only consumes
    // its own req errors; anything else keeps falling through.
    if (tunnel?.handleFrame(frame)) {
      return;
    }
    // Host metrics pushes while watched; a host that sends none changes
    // nothing, and the strip stays hidden.
    const hostMetrics = parseHostMetrics(frame);
    if (hostMetrics) {
      metrics?.handleFrame(hostMetrics);
      return;
    }
    const catalogReply = parseCatalog(frame);
    if (catalogReply) {
      catalog.replace(catalogReply);
      return;
    }
    const spawned = parseSpawned(frame);
    if (spawned) {
      shell.sheetSpawned(spawned.req, spawned.id);
      return;
    }
    const composed = parseComposed(frame);
    if (composed) {
      shell.sheetComposed(composed.req, composed.text);
      return;
    }
    // Dictation answers its own pending request: the consumer whose req
    // matches fills its textarea for review. Guests never send dictation,
    // so their stub drops it here.
    const transcribed = parseTranscribed(frame);
    if (transcribed) {
      shell.sheetTranscribed?.(transcribed.req, transcribed.text);
      return;
    }
    const scheduled = parseScheduled(frame);
    if (scheduled) {
      shell.sheetScheduled(scheduled.req, scheduled.item);
      return;
    }
    const scheduledList = parseScheduledList(frame);
    if (scheduledList) {
      shell.sheetScheduledList(scheduledList.req, scheduledList.items);
      return;
    }
    const quickPrompts = parseQuickPrompts(frame);
    if (quickPrompts) {
      shell.sheetQuickPrompts?.(quickPrompts.req, quickPrompts.items);
      return;
    }
    // The shelf half of v1: hello gates the whole feature, the rest is
    // list/push/removal/file-part. Every parser here is additive, so a
    // host that sends none of them changes nothing.
    const hello = parseHello(frame);
    if (hello !== null) {
      // The greeting carries what the host has: features gate the shelf,
      // the harness list narrows the New dialog to installed harnesses.
      catalog.setInstalledHarnesses(hello.harnesses);
      shelf?.handleHello(hello.features);
      shell.graphHello?.(hello.features);
      shell.webHello?.(hello.features);
      shell.resumeHello?.(hello.features);
      shell.dirHello?.(hello.features);
      shell.pushHello?.(hello.features);
      notifications?.handleHello(hello.features);
      return;
    }
    // The New dialog's Resume pane: the host's recorded conversations.
    // Without "session_resume" in hello the dialog never asks, so this
    // branch stays cold on an older host.
    const resumable = parseResumable(frame);
    if (resumable) {
      shell.resumeList?.(resumable.sessions);
      return;
    }
    const dirList = parseDirList(frame);
    if (dirList) {
      shell.dirList?.(dirList);
      return;
    }
    const shelfList = parseShelf(frame);
    if (shelfList) {
      shelf?.handleList(shelfList);
      return;
    }
    const shelfAdded = parseShelfAdded(frame);
    if (shelfAdded) {
      shelf?.handleAdded(shelfAdded);
      return;
    }
    const shelfRemoved = parseShelfRemoved(frame);
    if (shelfRemoved !== null) {
      shelf?.handleRemoved(shelfRemoved);
      return;
    }
    const filePart = parseFilePart(frame);
    if (filePart) {
      shelf?.handlePart(filePart);
      return;
    }
    const putReady = parseShelfPutReady(frame);
    if (putReady) {
      shelf?.handlePutReady(putReady);
      return;
    }
    const putAck = parseShelfPutAck(frame);
    if (putAck) {
      shelf?.handlePutAck(putAck);
      return;
    }
    // The push half: the host's key answer, then the ok/error settling
    // each subscribe or unsubscribe. A push frame never reaches a sheet.
    const pushKey = parsePushKey(frame);
    if (pushKey) {
      if (push?.handleKey(pushKey)) {
        return;
      }
      return;
    }
    const prefs = parsePushPrefs(frame);
    if (prefs !== null) {
      push?.handlePrefs(prefs);
      return;
    }
    const ok = parseOk(frame);
    if (ok !== null) {
      if (push?.handleOk(ok)) {
        return;
      }
      if (shelf?.handleOk(ok)) {
        return;
      }
      if (shell.graphControlOk?.(ok)) {
        return;
      }
      shell.sheetOk(ok);
      return;
    }
    const forbidden = parseForbidden(frame);
    if (forbidden) {
      // A denied guest attach never touches a sheet: the guest view
      // paints its own unauthorized state. Without a guest handler (the
      // owner flow, which the hub never forbids) the frame falls through
      // to the generic error below.
      if (onForbidden) {
        onForbidden(forbidden.id);
        return;
      }
    }
    const error = parseError(frame);
    if (error) {
      // A refused push request lands on the push row's note, never a dialog.
      if (push?.handleError(error.req, error.message)) {
        return;
      }
      // The crossing point to the client: host paths die here, so every
      // present and future caller — sheets, guests — is covered.
      const clean = { ...error, message: sanitizeRemoteError(error.code, error.message) };
      // A shelf transfer answers its own req (busy, not_found, …) and
      // must never surface as a dialog error.
      if (shelf?.handleError(clean)) {
        return;
      }
      // A failed graph watch paints in the graph view, never as a dialog.
      if (graphs?.handleWatchError(clean.message, clean.req)) {
        return;
      }
      // A refused pause or continue lands on the graph view's note.
      if (shell.graphControlError?.(clean.req, clean.message)) {
        return;
      }
      // A failed Close answers its own req and stays in the session view.
      if (shell.killError?.(clean.req, clean.message)) {
        return;
      }
      shell.sheetError(clean.message, clean.req, clean.code);
    }
  }

  return { handleSnapshot, handleFrame };
}
