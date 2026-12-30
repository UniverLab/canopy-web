// SPDX-License-Identifier: Apache-2.0
// The shelf controller: one object the shell, the frame router and both
// entry points share. It owns the item lists, the transfer queue and the
// blob URL cache (shelf-store.ts) plus the sheet (shelf.ts), and it
// stays completely silent until hello.features carries "shelf" — no
// request out, no surface up. Every shelf is prefetched from the
// session store, once per connection, and shown as one union sheet.

import { readRawDraft, saveDraft } from "./draft.js";
import { previewKind, resolveMime } from "./preview.js";
import { buildShelfDelete, newReqId } from "./protocol.js";
import type { FilePart, ReplyError, ShelfItem, ShelfList } from "./protocol.js";
import { deleteLabel } from "./shelf-delete.js";
import type { DeleteSource, DeleteSurface, ViewerCurrent } from "./shelf-delete.js";
import {
  BlobLru,
  LRU_MAX_BYTES,
  OFFLINE_ITEM_BYTES,
  ShelfFetcher,
  ShelfStore,
  loadOfflineShelf,
  saveOfflineShelf,
  shelfListRequest,
  shelfMarker,
} from "./shelf-store.js";
import type { ShelfKey } from "./shelf-store.js";
import { ShelfFileCache } from "./shelf-file-cache.js";
import type { CachedFileScope } from "./shelf-file-cache.js";
import { ShelfSheet } from "./shelf.js";
import { ShelfPage } from "./shelf-page.js";
import type { ShelfPageOwner, ShelfPageSend } from "./shelf-page.js";
import type { ShelfAttach } from "./shelf-viewer-attach.js";
import type { SessionStore } from "./sessions.js";
import { UploadQueue } from "./upload.js";
import type { ShelfPutAck, ShelfPutReady, UploadAttachment, UploadOrigin, UploadTaskView } from "./upload.js";

/** What the shell needs to render the badge and open the union sheet. */
export interface ShelfHandle {
  subscribe: (listener: () => void) => () => void;
  enabled: () => boolean;
  /** The unseen files on every shelf together. */
  unseenTotal: () => number;
  /** True while the Files sheet is up (the Files button's folder opens). */
  isOpen: () => boolean;
  open: (parent: HTMLElement) => void;
  /** The relay link went down: a viewer delete still in flight fails at once. */
  connectionDropped: () => void;
  close: () => void;
  /** Mount the Files page into a home slot or session pane; `attach` adds Attach, `send` is the row's Send. */
  mountPage: (host: HTMLElement, uploadTarget: () => string | null, attach?: ShelfAttach, send?: ShelfPageSend | null) => void;
  /** Drop the Files page; the sheet picker is untouched. */
  closePage: () => void;
  /** The Files page shows now: arrivals land on screen, nothing stays unseen. */
  setPageVisible: (visible: boolean) => void;
  /** hello.features carried shelf_upload: the attach UI may exist. */
  uploadEnabled: () => boolean;
  uploads: () => UploadTaskView[];
  startUploads: (files: File[], target: string | null, origin: UploadOrigin) => void;
  cancelUpload: (id: string) => void;
  /** Re-send a dropped upload's begin with its own sha and parts. */
  retryUpload: (id: string) => void;
  takeAttachment: (id: string) => UploadAttachment | null;
  /** A known file's id; openPageFile opens its viewer on the mounted page. */
  hasFile: (fileId: string) => boolean;
  openPageFile: (fileId: string) => boolean;
}

/** What the frame router pushes into the shelf. */
export interface ShelfFrames {
  handleHello: (features: string[]) => void;
  handleList: (list: ShelfList) => void;
  handleAdded: (item: ShelfItem) => void;
  handleRemoved: (fileId: string) => void;
  handlePart: (part: FilePart) => boolean;
  handleOk: (req: string) => boolean;
  handleError: (error: ReplyError) => boolean;
  handlePutReady: (frame: ShelfPutReady) => void;
  handlePutAck: (frame: ShelfPutAck) => void;
}

export interface ShelfDeps {
  /** False when the frame could not be sent (no connection yet). */
  send: (data: string) => boolean;
  /** The session list the row counts are prefetched for. */
  sessions?: SessionStore;
  /** Blob byte cap; tests use a small one to reach eviction fast. */
  lruBytes?: number;
  /** The on-phone copies of downloaded files; tests inject a fake store. */
  files?: ShelfFileCache;
}

/** One delete request on the wire, waiting for its ok, error or the push. */
interface DeleteAttempt {
  fileId: string;
  label: string;
  source: DeleteSource;
  /** A failed attempt stays known: a late ok still settles the file. */
  failed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** A viewer attempt with no answer after this long fails (the host is silent). */
const VIEWER_TIMEOUT_MS = 10000;
const NO_ANSWER = "No answer from your computer. Try again.";
const CONNECTION_LOST = "Connection lost. Try again when it is back.";

/** The notice a settled delete leaves in the list, for the file shown. */
function settledNotice(view: ViewerCurrent): string {
  return view.tapped ? `Deleted ${view.label}` : `${view.label} is no longer available`;
}

export class ShelfController implements ShelfHandle, ShelfFrames {
  private readonly store = new ShelfStore();
  private readonly lru: BlobLru;
  private readonly fetcher: ShelfFetcher;
  private readonly queue: UploadQueue;
  private readonly send: (data: string) => boolean;
  private readonly sessions: SessionStore | null;
  private readonly requested = new Set<string>();
  /** Delete requests on the wire, by request id, until their file settles. */
  private readonly attempts = new Map<string, DeleteAttempt>();
  /** Deletes whose push landed first: the late reply is swallowed, never shown. */
  private readonly settledDeletes = new Set<string>();
  private readonly pendingDeletes = new Set<string>();
  /** Files this device uploaded on this connection: the Yours section. */
  private readonly uploaded = new Set<string>();
  private uploadsEnabled = false;
  private readonly stopSessions: (() => void) | null;
  private stopStore: (() => void) | null = null;
  private sheet: ShelfSheet | null = null;
  private page: ShelfPage | null = null;
  /** True while the mounted Files page is the visible pane. */
  private pageVisible = false;
  /** The shell's listeners: store changes plus the sheet opening/closing. */
  private readonly uiListeners = new Set<() => void>();
  /** While a hello swaps the shelves, the sheet keeps showing the old list. */
  private applyingHello = false;
  /** Session shelves kept across a reconnect until their fresh reply or session list lands. */
  private readonly staleSessions = new Set<string>();
  /** Cached UTF-8 previews for lightweight offline text/markdown items. */
  private readonly offlinePreviews = new Map<string, string>();
  private readonly utf8Decoder = new TextDecoder();
  private readonly utf8Encoder = new TextEncoder();
  private readonly files: ShelfFileCache;
  /** The user and host whose stored copies apply; null while either is unknown. */
  private scope: CachedFileScope | null = null;

  constructor(deps: ShelfDeps) {
    this.send = deps.send;
    this.sessions = deps.sessions ?? null;
    this.lru = new BlobLru(deps.lruBytes ?? LRU_MAX_BYTES);
    this.files = deps.files ?? new ShelfFileCache();
    this.queue = new UploadQueue({
      send: deps.send,
      notify: () => this.notifyUi(),
    });
    this.fetcher = new ShelfFetcher({
      send: deps.send,
      lru: this.lru,
      files: this.files,
      scope: () => this.scope,
      onBlob: (fileId, url, bytes) => {
        this.captureOfflinePreview(fileId, bytes);
        this.sheet?.applyBlob(fileId, url);
        this.page?.applyBlob(fileId, url);
      },
      onProgress: (fileId, got) => {
        this.sheet?.applyDownloadProgress(fileId, got);
        this.page?.applyDownloadProgress(fileId, got);
      },
      onFailed: (fileId, text) => this.forwardDownloadFailed(fileId, text),
    });
    this.stopStore = this.store.subscribe(() => {
      // A hello clears the lists before the fresh replies land: the sheet
      // keeps the old rows until they do, so the viewer never blinks.
      if (this.applyingHello) {
        return;
      }
      if (!this.store.enabled) {
        this.close();
        this.closePage();
        return;
      }
      const sheet = this.sheet;
      if (sheet?.isOpen) {
        sheet.refresh(this.store.unionItems(this.sessionKinds()));
      }
      const page = this.page;
      if (page?.isMounted) {
        page.refresh(this.store.unionItems(this.sessionKinds()));
      }
    });
    this.stopSessions =
      deps.sessions?.subscribe(() => {
        this.pruneStaleSessions();
        this.sync();
      }) ?? null;
    this.hydrateOffline(globalThis.navigator?.onLine === false);
  }

  subscribe(listener: () => void): () => void {
    const stopStore = this.store.subscribe(listener);
    this.uiListeners.add(listener);
    return () => {
      stopStore();
      this.uiListeners.delete(listener);
    };
  }

  private notifyUi(): void {
    for (const listener of this.uiListeners) {
      listener();
    }
  }

  enabled(): boolean {
    return this.store.enabled;
  }

  isOpen(): boolean {
    return this.sheet?.isOpen ?? false;
  }

  unseenTotal(): number {
    return this.store.enabled ? this.store.unseenTotal() : 0;
  }

  uploadEnabled(): boolean {
    return this.uploadsEnabled && this.store.enabled;
  }

  uploads(): UploadTaskView[] {
    return this.uploadEnabled() ? this.queue.views() : [];
  }

  startUploads(files: File[], target: string | null, origin: UploadOrigin): void {
    if (this.uploadEnabled()) {
      this.queue.add(files, target, origin);
    }
  }

  cancelUpload(id: string): void {
    this.queue.cancel(id);
  }
  hasFile(fileId: string): boolean {
    return this.store.unionItems(this.sessionKinds()).some((row) => row.file_id === fileId);
  }
  openPageFile(fileId: string): boolean { return this.page?.openById(fileId) ?? false; }

  retryUpload(id: string): void {
    if (this.uploadEnabled()) {
      this.queue.retry(id);
    }
  }

  takeAttachment(id: string): UploadAttachment | null {
    return this.queue.takeAttachment(id);
  }

  open(parent: HTMLElement): void {
    if (!this.store.enabled) {
      return;
    }
    this.close();
    const sheet = this.createSheet();
    this.sheet = sheet;
    sheet.open(parent);
    this.notifyUi();
  }

  /** The session kinds the union reads, so terminal shelves stay out. */
  private sessionKinds(): Map<string, string> {
    const kinds = new Map<string, string>();
    for (const item of this.sessions?.list() ?? []) {
      kinds.set(item.id, item.kind);
    }
    return kinds;
  }

  mountPage(host: HTMLElement, uploadTarget: () => string | null, attach?: ShelfAttach, send?: ShelfPageSend | null): void {
    if (!this.store.enabled) {
      return;
    }
    this.closePage();
    const page = new ShelfPage({
      ...this.pageOwner(send ?? null, attach),
      uploadEnabled: () => this.uploadEnabled(),
      startUploads: (files, target) => this.startUploads(files, target, "files"),
      uploadTarget,
      attach,
    });
    this.page = page;
    page.mount(host);
    this.notifyUi();
  }

  closePage(): void {
    this.page?.unmount();
    this.page = null;
    this.pageVisible = false;
  }

  setPageVisible(visible: boolean): void {
    this.pageVisible = visible;
    if (visible && this.page?.isMounted) {
      // Showing the page marks everything on it as seen, like the sheet.
      this.store.markSeen();
      this.notifyUi();
    }
  }

  private pageOwner(send: ShelfPageSend | null, attach?: ShelfAttach): Omit<ShelfPageOwner, "uploadEnabled" | "startUploads" | "uploadTarget"> {
    return {
      // A session surface sends straight to its open session; the home tab goes through the chooser instead.
      canSend: (fileId) => send?.canSend(fileId) ?? attach?.canAttach() ?? false,
      onSend: send ? (item) => send.onSend(item) : attach ? (item) => attach.onAttach(item) : null,
      items: () => this.store.unionItems(this.sessionKinds()),
      ensure: (item) => this.fetcher.ensure(item),
      requestAll: () => this.requestShelves(false),
      markSeen: () => this.store.markSeen(),
      blobUrl: (fileId) => this.lru.get(fileId),
      blob: (fileId) => this.lru.blob(fileId),
      pin: (fileId) => this.lru.pin(fileId),
      unpin: (fileId) => this.lru.unpin(fileId),
      isYours: (item) =>
        this.uploaded.has(item.file_id) || item.origin === "device" || item.origin === "upload",
      onDelete: (item, source) => this.deleteFile(item, source),
    };
  }

  private createSheet(): ShelfSheet {
    const sheet = new ShelfSheet({
      ...this.pageOwner(null),
      onClosed: () => {
        if (this.sheet === sheet) {
          this.sheet = null;
        }
        this.notifyUi();
      },
    });
    return sheet;
  }

  close(): void {
    this.sheet?.close();
    this.sheet = null;
  }

  /** Delete one shelf file now: no confirm, the host answers the truth. */
  deleteFile(item: ShelfItem, source: DeleteSource = "cell"): void {
    if (!this.store.enabled || this.pendingDeletes.has(item.file_id)) {
      return;
    }
    const req = newReqId();
    if (!this.send(buildShelfDelete(req, item.file_id))) {
      return;
    }
    const attempt: DeleteAttempt = {
      fileId: item.file_id,
      label: deleteLabel(item),
      source,
      failed: false,
      timer: null,
    };
    if (source === "viewer") {
      attempt.timer = setTimeout(() => this.timeOut(req), VIEWER_TIMEOUT_MS);
    }
    this.attempts.set(req, attempt);
    this.pendingDeletes.add(item.file_id);
    for (const surface of this.surfaces()) {
      surface.deleteState(item.file_id, true, null);
    }
  }

  /** The viewer's attempt got no answer in time: it fails, and can be retried. */
  private timeOut(req: string): void {
    const attempt = this.attempts.get(req);
    if (attempt && !attempt.failed) {
      this.failViewerAttempt(attempt, NO_ANSWER);
    }
  }

  /** The relay link went down: every viewer attempt still in flight fails. */
  connectionDropped(): void {
    for (const attempt of this.attempts.values()) {
      if (attempt.source === "viewer" && !attempt.failed) {
        this.failViewerAttempt(attempt, CONNECTION_LOST);
      }
    }
    for (const item of this.fetcher.suspendedItems()) {
      this.forwardDownloadFailed(item.file_id, CONNECTION_LOST);
    }
  }

  /** A download that will not finish: the sheet and page show why, in the viewer. */
  private forwardDownloadFailed(fileId: string, text: string): void {
    this.sheet?.applyDownloadFailed(fileId, text);
    this.page?.applyDownloadFailed(fileId, text);
  }

  /** A viewer attempt failed: the button works again, the viewer shows why. */
  private failViewerAttempt(attempt: DeleteAttempt, text: string): void {
    attempt.failed = true;
    this.clearTimer(attempt);
    this.pendingDeletes.delete(attempt.fileId);
    for (const surface of this.surfaces()) {
      surface.deleteState(attempt.fileId, false, null);
      surface.viewerError(attempt.fileId, text);
    }
  }

  private clearTimer(attempt: DeleteAttempt): void {
    if (attempt.timer !== null) {
      clearTimeout(attempt.timer);
      attempt.timer = null;
    }
  }

  private clearAttempts(): void {
    for (const attempt of this.attempts.values()) {
      this.clearTimer(attempt);
    }
    this.attempts.clear();
  }

  /** The sheet and the Files page: whichever is up gets the delete state. */
  private surfaces(): DeleteSurface[] {
    const list: DeleteSurface[] = [];
    if (this.sheet) {
      list.push(this.sheet);
    }
    if (this.page) {
      list.push(this.page);
    }
    return list;
  }

  /**
   * The file is gone: its attempts end (a late reply is swallowed), and a
   * viewer still on it closes with a word in the list. Any signal that
   * says so lands here first, so the first one to arrive wins.
   */
  private settleFile(fileId: string): void {
    for (const [req, attempt] of this.attempts) {
      if (attempt.fileId === fileId) {
        this.clearTimer(attempt);
        this.attempts.delete(req);
        this.settledDeletes.add(req);
      }
    }
    this.pendingDeletes.delete(fileId);
    for (const surface of this.surfaces()) {
      surface.deleteState(fileId, false, null);
      const view = surface.viewerCurrent();
      if (view?.fileId === fileId) {
        surface.closeViewer();
        surface.showNotice(settledNotice(view));
      }
    }
  }

  // --- frame handlers -------------------------------------------------

  handleHello(features: string[]): void {
    const on = features.includes("shelf");
    this.applyingHello = true;
    try {
      this.applyHello(features, on);
    } finally {
      this.applyingHello = false;
    }
  }

  private applyHello(features: string[], on: boolean): void {
    this.uploadsEnabled = features.includes("shelf_upload");
    // Everything below belonged to the previous connection. The wanted
    // files survive the reset: the new connection asks for them again,
    // so a chunk download interrupted by a reconnect resumes instead of
    // stalling with nothing in flight.
    const suspended = this.fetcher.suspendedItems();
    this.fetcher.reset();
    this.queue.reset();
    this.uploaded.clear();
    this.requested.clear();
    this.clearAttempts();
    this.settledDeletes.clear();
    // Ahead of the reset's re-render, so no disabled delete from the old
    // connection survives into the new one (this also clears its line).
    for (const fileId of this.pendingDeletes) {
      for (const surface of this.surfaces()) {
        surface.deleteState(fileId, false, null);
      }
    }
    this.pendingDeletes.clear();
    if (on && this.store.enabled) {
      // Keep the previous connection's rows until each shelf's fresh reply
      // replaces it, so an early empty host reply never closes the viewer.
      this.staleSessions.clear();
      for (const id of this.store.sessionKeys()) {
        this.staleSessions.add(id);
      }
      this.store.clearUnseen();
    } else {
      this.staleSessions.clear();
      this.store.reset();
    }
    if (!on) {
      this.close();
      this.lru.clear();
      this.fetcher.forget();
    }
    this.store.setEnabled(on);
    if (on) {
      this.sync();
      for (const item of suspended) {
        this.fetcher.ensure(item);
      }
    }
  }

  handleList(list: ShelfList): void {
    if (!this.store.enabled) {
      return;
    }
    if (list.id !== null) {
      this.staleSessions.delete(list.id);
    }
    this.store.replace(list);
    this.persistOffline();
    // A reply proves the link is up: anything queued may go now.
    this.fetcher.pump();
  }

  handleAdded(item: ShelfItem): void {
    if (!this.store.enabled) {
      return;
    }
    // The union sheet shows every shelf, so any arrival while it is up
    // is already on screen — and so is the Files page while it shows.
    const viewing = this.sheet?.isOpen === true || (this.page?.isMounted === true && this.pageVisible);
    if (this.queue.confirmAdded(item) || item.origin === "device" || item.origin === "upload") {
      this.uploaded.add(item.file_id);
    }
    this.store.add(item, viewing);
    this.persistOffline();
  }

  handleRemoved(fileId: string): void {
    if (!this.store.enabled) {
      return;
    }
    this.settleFile(fileId);
    this.store.remove(fileId);
    this.offlinePreviews.delete(fileId);
    // Those bytes belonged to a file the host took back: a future file
    // wearing the same id must be fetched again, never served stale.
    this.lru.evict(fileId);
    this.fetcher.forget(fileId);
    if (this.scope) {
      void this.files.delete(this.scope, fileId);
    }
    this.persistOffline();
  }

  handlePart(part: FilePart): boolean {
    if (!this.store.enabled) {
      return false;
    }
    return this.fetcher.handlePart(part);
  }

  handleOk(req: string): boolean {
    if (!this.store.enabled) {
      return false;
    }
    if (this.settledDeletes.delete(req)) {
      return true;
    }
    const attempt = this.attempts.get(req);
    if (!attempt) {
      return false;
    }
    // The host took it: the file is gone, the list drops it on the push.
    this.attempts.delete(req);
    this.clearTimer(attempt);
    this.settleFile(attempt.fileId);
    return true;
  }

  handleError(error: ReplyError): boolean {
    if (!this.store.enabled) {
      return false;
    }
    if (error.req !== null) {
      if (this.settledDeletes.delete(error.req)) {
        return true;
      }
      const attempt = this.attempts.get(error.req);
      if (attempt) {
        return this.handleDeleteError(error.req ?? "", error, attempt);
      }
    }
    if (this.queue.handleError(error)) {
      return true;
    }
    return this.fetcher.handleError(error);
  }

  /** A delete the host refused: not_found removes the file, the rest fail it. */
  private handleDeleteError(req: string, error: ReplyError, attempt: DeleteAttempt): boolean {
    this.attempts.delete(req);
    this.clearTimer(attempt);
    // Already gone host-side: not_found removes like the push would.
    if (error.code === "not_found") {
      this.handleRemoved(attempt.fileId);
      return true;
    }
    if (attempt.source === "cell") {
      this.finishDelete(attempt.fileId, attempt.label);
      return true;
    }
    // A viewer attempt that already failed ignores a second error.
    if (!attempt.failed) {
      this.failViewerAttempt(attempt, `Couldn't delete ${attempt.label}`);
    }
    return true;
  }

  /** A cell delete answered with an error: the control re-enables, the line follows. */
  private finishDelete(fileId: string, error: string | null = null): void {
    this.pendingDeletes.delete(fileId);
    for (const surface of this.surfaces()) {
      surface.deleteState(fileId, false, error);
    }
  }

  handlePutReady(frame: ShelfPutReady): void {
    this.queue.handleReady(frame);
  }

  handlePutAck(frame: ShelfPutAck): void {
    this.queue.handleAck(frame);
  }

  /** Leaving or switching hosts: nothing of this host's shelf stays. */
  reset(): void {
    this.handleHello([]);
  }

  dispose(): void {
    this.clearAttempts();
    this.close();
    this.closePage();
    this.fetcher.reset();
    this.fetcher.forget();
    this.queue.reset();
    this.lru.clear();
    this.staleSessions.clear();
    this.stopStore?.();
    this.stopStore = null;
    this.stopSessions?.();
    this.store.reset();
  }

  // --- outbound -------------------------------------------------------

  /** Drop session shelves from a prior connection once a fresh session list omits them. */
  private pruneStaleSessions(): void {
    if (!this.store.enabled || this.staleSessions.size === 0 || !this.sessions) {
      return;
    }
    const live = new Set(this.sessions.list().map((item) => item.id));
    for (const id of [...this.staleSessions]) {
      if (!live.has(id)) {
        this.staleSessions.delete(id);
        this.dropStoredFiles(id);
        this.store.dropSession(id);
      }
    }
  }

  /** An ended session's files leave the phone with its shelf. */
  private dropStoredFiles(sessionId: string): void {
    const scope = this.scope;
    if (!scope) {
      return;
    }
    for (const item of this.store.unionItems(this.sessionKinds())) {
      if (item.session_id === sessionId) {
        void this.files.delete(scope, item.file_id);
      }
    }
  }

  /**
   * The user and host this shelf belongs to, from now on. Naming a user
   * remembers them, so an offline boot can still find their copies.
   */
  setScope(scope: CachedFileScope | null): void {
    this.scope = scope;
    if (scope) {
      void this.files.rememberOwner(scope.uid);
    }
  }

  /** The user this browser last showed files for, or null when none is known. */
  lastOwnerUid(): Promise<number | null> {
    return this.files.lastOwner();
  }

  /**
   * Sign-out (and Forget, which signs out too) drops the user's stored
   * copies on every host. Waits, so the copies are gone before the sign-in
   * screen shows.
   */
  async purgeStoredFiles(): Promise<void> {
    const scope = this.scope;
    if (!scope) {
      return;
    }
    this.fetcher.forget();
    await this.files.clearUser(scope.uid);
    this.scope = null;
  }

  /** Ask for every shelf the union needs, once per connection. */
  private sync(): void {
    if (!this.store.enabled) {
      return;
    }
    this.requestShelves(true);
  }

  private requestShelves(once: boolean): void {
    this.requestList(null, once);
    for (const session of this.sessions?.list() ?? []) {
      this.requestList(session.id, once);
    }
  }

  private requestList(key: ShelfKey, once: boolean): void {
    const marker = shelfMarker(key);
    if (once && this.requested.has(marker)) {
      return;
    }
    if (!this.send(shelfListRequest(newReqId(), key))) {
      return;
    }
    this.requested.add(marker);
  }

  /** Hydrate cached offline shelf metadata and UTF-8 previews. */
  hydrateOffline(enable = true): boolean {
    const cached = loadOfflineShelf();
    if (cached.draft && readRawDraft() === null) {
      saveDraft(cached.draft);
    }
    if (cached.items.length === 0) {
      return false;
    }
    for (const [id, text] of cached.previews) {
      this.offlinePreviews.set(id, text);
    }
    if (enable) {
      this.store.hydrate(cached.items);
      for (const item of cached.items) {
        const preview = cached.previews.get(item.file_id);
        if (preview !== undefined) {
          const mime = resolveMime(item.mime, item.name) || "text/plain";
          this.lru.put(item.file_id, this.utf8Encoder.encode(preview), mime);
        }
      }
      this.store.setEnabled(true);
    }
    return true;
  }

  private captureOfflinePreview(fileId: string, bytes: Uint8Array): void {
    if (bytes.byteLength > OFFLINE_ITEM_BYTES) {
      return;
    }
    const item = this.store.unionItems(this.sessionKinds()).find((row) => row.file_id === fileId);
    if (!item) {
      return;
    }
    const kind = previewKind(item.mime, item.name);
    if (kind !== "text" && kind !== "markdown") {
      return;
    }
    this.offlinePreviews.set(fileId, this.utf8Decoder.decode(bytes));
    this.persistOffline();
  }

  private persistOffline(): void {
    if (!this.store.enabled) {
      return;
    }
    saveOfflineShelf(this.store.unionItems(this.sessionKinds()), this.offlinePreviews);
  }
}
