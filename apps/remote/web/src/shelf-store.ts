// SPDX-License-Identifier: Apache-2.0
// The session shelf's data half: the per-shelf item lists behind the
// union Files sheet (with the total unseen badge), the blob URL cache
// that keeps the shelf inside 50 MB of memory, and the transfer queue
// behind shelf_get — at most two files in flight, parts reassembled in
// part order, a busy reply retried after 500 ms. No DOM here: the
// sheet, the viewer and the controller live in shelf.ts and
// shelf-controller.ts.

import { DRAFT_STORAGE_KEY, parseStoredDraft, readRawDraft } from "./draft.js";
import { buildShelfGet, buildShelfList, newReqId } from "./protocol.js";
import type { FilePart, PromptDraft, ReplyError, ShelfItem, ShelfList } from "./protocol.js";
import { previewKind, resolveMime } from "./preview.js";
import type { CachedFileScope } from "./shelf-file-cache.js";
import { PartialDownloads } from "./shelf-partial.js";
import { joinParts, receivedBytes } from "./shelf-parts.js";
import type { PartEntry } from "./shelf-parts.js";

/** A shelf to address: a session id, or null for the host's own shelf. */
export type ShelfKey = string | null;

/**
 * The unseen map's key for the host shelf. A session id can never carry
 * a NUL, so the marker can never collide with a real session.
 */
export const HOST_SHELF_MARKER = "\u0000host";

/** The unseen map's key for a shelf: the session id, or the host marker. */
export function shelfMarker(key: ShelfKey): string {
  return key === null ? HOST_SHELF_MARKER : key;
}

/** Most blob bytes the shelf keeps alive before the oldest is revoked. */
export const LRU_MAX_BYTES = 50 * 1024 * 1024;
/** Most shelf_get transfers the browser runs at once. */
export const MAX_TRANSFERS = 2;
/** How long a busy reply waits before the file is requested again. */
export const BUSY_RETRY_MS = 500;

/** The item lists and the unseen badge, one notify per change. */
export class ShelfStore {
  private enabledFlag = false;
  private hostItems: ShelfItem[] = [];
  private readonly sessionItems = new Map<string, ShelfItem[]>();
  private readonly unseenFiles = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();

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

  get enabled(): boolean {
    return this.enabledFlag;
  }

  setEnabled(on: boolean): void {
    if (this.enabledFlag === on) {
      return;
    }
    this.enabledFlag = on;
    this.notify();
  }

  /** A fresh hello: the lists and the badges were the old connection's. */
  reset(): void {
    this.hostItems = [];
    this.sessionItems.clear();
    this.unseenFiles.clear();
    this.notify();
  }

  /** A reconnect with the shelf still on: drop badges, keep rows until replaced. */
  clearUnseen(): void {
    if (this.unseenFiles.size === 0) {
      return;
    }
    this.unseenFiles.clear();
    this.notify();
  }

  /** Session ids currently holding cached rows. */
  sessionKeys(): string[] {
    return [...this.sessionItems.keys()];
  }

  /** Drop one session shelf whose session no longer exists on the host. */
  dropSession(sessionId: string): void {
    if (this.sessionItems.delete(sessionId)) {
      this.notify();
    }
  }

  /** Hydrate cached offline items without wiping unseen state. */
  hydrate(items: ShelfItem[]): void {
    this.hostItems = [];
    this.sessionItems.clear();
    for (const item of items) {
      if (item.session_id === null) {
        this.hostItems.push(item);
      } else {
        const list = this.sessionItems.get(item.session_id) ?? [];
        list.push(item);
        this.sessionItems.set(item.session_id, list);
      }
    }
    this.notify();
  }

  /** A shelf reply replaces that shelf wholesale. */
  replace(list: ShelfList): void {
    if (list.id === null) {
      this.hostItems = list.items;
    } else {
      this.sessionItems.set(list.id, list.items);
    }
    this.notify();
  }

  /**
   * A pushed file lands on top of its shelf. `seen` is true while the
   * union sheet is on screen: a file the person is already looking at
   * is not unseen, so the badge only counts arrivals nobody has seen.
   */
  add(item: ShelfItem, seen = false): void {
    if (item.session_id === null) {
      this.hostItems = [item, ...this.hostItems.filter((row) => row.file_id !== item.file_id)];
    } else {
      const key = item.session_id;
      const list = this.sessionItems.get(key) ?? [];
      this.sessionItems.set(key, [item, ...list.filter((row) => row.file_id !== item.file_id)]);
    }
    if (!seen) {
      const marker = shelfMarker(item.session_id);
      const files = this.unseenFiles.get(marker) ?? new Set<string>();
      files.add(item.file_id);
      this.unseenFiles.set(marker, files);
    }
    this.notify();
  }

  /** Drops a file everywhere it appears, badge included. */
  remove(fileId: string): void {
    let changed = false;
    const keep = (rows: ShelfItem[]): ShelfItem[] => {
      const next = rows.filter((row) => row.file_id !== fileId);
      if (next.length !== rows.length) {
        changed = true;
      }
      return next;
    };
    this.hostItems = keep(this.hostItems);
    for (const [key, rows] of this.sessionItems) {
      this.sessionItems.set(key, keep(rows));
    }
    for (const [marker, files] of this.unseenFiles) {
      if (files.delete(fileId)) {
        changed = true;
        if (files.size === 0) {
          this.unseenFiles.delete(marker);
        }
      }
    }
    if (changed) {
      this.notify();
    }
  }

  /** The union sheet opened: nothing on any shelf is unseen any more. */
  markSeen(): void {
    if (this.unseenFiles.size === 0) {
      return;
    }
    this.unseenFiles.clear();
    this.notify();
  }

  /**
   * Every shelf's items as one list, deduped by file_id (the host's copy
   * wins, then the earliest session's), in arrival order: the views
   * sort it (shelf-order.ts) so the sheet, page and viewer agree. A session the kinds
   * map calls `terminal` contributes nothing: the union rule excludes
   * terminal-kind files, so a stale terminal row never reaches the sheet.
   */
  unionItems(kinds?: Map<string, string>): ShelfItem[] {
    const seen = new Map<string, ShelfItem>();
    for (const row of this.hostItems) {
      if (!seen.has(row.file_id)) {
        seen.set(row.file_id, row);
      }
    }
    for (const [sessionId, rows] of this.sessionItems) {
      if (kinds?.get(sessionId) === "terminal") {
        continue;
      }
      for (const row of rows) {
        if (!seen.has(row.file_id)) {
          seen.set(row.file_id, row);
        }
      }
    }
    return [...seen.values()];
  }

  unseen(sessionId: string): number {
    return this.unseenFiles.get(shelfMarker(sessionId))?.size ?? 0;
  }

  /** The unseen files on every shelf together: the one badge number. */
  unseenTotal(): number {
    let total = 0;
    for (const files of this.unseenFiles.values()) {
      total += files.size;
    }
    return total;
  }
}

interface BlobEntry {
  url: string;
  blob: Blob;
  bytes: number;
}

/**
 * Blob URLs the shelf keeps alive, newest last. Crossing the cap revokes
 * the least recently used URL; a single file larger than the cap still
 * stays (evicting it would leave nothing to show).
 */
export class BlobLru {
  private readonly maxBytes: number;
  private readonly entries = new Map<string, BlobEntry>();
  private totalBytes = 0;
  /** Files on screen in the viewer: eviction skips them until they close. */
  private readonly pinned = new Set<string>();

  constructor(maxBytes: number = LRU_MAX_BYTES) {
    this.maxBytes = maxBytes;
  }

  get(fileId: string): string | null {
    const entry = this.entries.get(fileId);
    if (!entry) {
      return null;
    }
    // Re-queue it as the most recently used.
    this.entries.delete(fileId);
    this.entries.set(fileId, entry);
    return entry.url;
  }

  /** The bytes behind a url, for the text preview; null until loaded. */
  blob(fileId: string): Blob | null {
    return this.entries.get(fileId)?.blob ?? null;
  }

  put(fileId: string, data: Uint8Array, mime: string): string {
    this.drop(fileId);
    // The copy keeps the blob on a plain ArrayBuffer (never a view into
    // somebody else's buffer) and gives the URL exactly these bytes.
    const blob = new Blob([new Uint8Array(data)], { type: mime });
    const url = URL.createObjectURL(blob);
    this.entries.set(fileId, { url, blob, bytes: data.byteLength });
    this.totalBytes += data.byteLength;
    while (this.totalBytes > this.maxBytes && this.entries.size > 1) {
      // The file on screen is never the price of room: it stays past the
      // cap while every other file follows the normal rule.
      const oldest = [...this.entries.keys()].find((id) => !this.pinned.has(id));
      if (oldest === undefined) {
        break;
      }
      this.drop(oldest);
    }
    return url;
  }

  /** Keep this file's url alive while the viewer shows it. */
  pin(fileId: string): void {
    this.pinned.add(fileId);
  }

  /** The viewer moved on: the file follows the normal rule again. */
  unpin(fileId: string): void {
    this.pinned.delete(fileId);
  }

  clear(): void {
    for (const fileId of [...this.entries.keys()]) {
      this.drop(fileId);
    }
    this.pinned.clear();
  }

  /**
   * One file's url goes now: a shelf_removed upstream makes those bytes
   * stale, so a later file wearing the same id must be fetched again
   * instead of being served from the cache.
   */
  evict(fileId: string): void {
    this.pinned.delete(fileId);
    this.drop(fileId);
  }

  get bytes(): number {
    return this.totalBytes;
  }

  private drop(fileId: string): void {
    const entry = this.entries.get(fileId);
    if (!entry) {
      return;
    }
    this.entries.delete(fileId);
    this.totalBytes -= entry.bytes;
    URL.revokeObjectURL(entry.url);
  }
}

/** The stored copies the fetcher reads before asking the host again. */
export interface StoredFiles {
  get: (scope: CachedFileScope, item: ShelfItem) => Promise<Uint8Array | null>;
  put: (scope: CachedFileScope, item: ShelfItem, bytes: Uint8Array) => Promise<boolean>;
}

interface FetchDeps {
  /** False when the frame could not be sent; the file is then retried. */
  send: (data: string) => boolean;
  lru: BlobLru;
  /** A finished file: its object URL and the bytes that made it. */
  onBlob: (fileId: string, url: string, bytes: Uint8Array) => void;
  /** Bytes received so far for a file still downloading (a resume starts above 0). */
  onProgress?: (fileId: string, got: number) => void;
  /** A file that will not arrive: the reason, for the viewer to show. */
  onFailed?: (fileId: string, text: string) => void;
  /** The stored copies; with no store or no scope every file is fetched. */
  files?: StoredFiles;
  /** Whose copies apply right now (null while the user or host is unknown). */
  scope?: () => CachedFileScope | null;
}

interface Transfer {
  item: ShelfItem;
  parts: { part: number; data: Uint8Array }[];
  fromPart?: number;
}

/**
 * Shelf_get as the sheet drives it: one request per file, at most
 * MAX_TRANSFERS of them at a time, the rest queued. Parts are joined in
 * part order (the channel is ordered, but the index decides anyway, so
 * one host that numbers from 1 or re-sends a part still assembles).
 */
export class ShelfFetcher {
  private readonly deps: FetchDeps;
  private readonly queue: ShelfItem[] = [];
  private readonly wanted = new Set<string>();
  private readonly inFlight = new Map<string, Transfer>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  /** Parts a cut-short download received, kept for the next request. */
  private readonly partials = new PartialDownloads();
  /** Files being read back from the stored copies, not yet queued. */
  private readonly restoring = new Map<string, ShelfItem>();
  /** Bumped by reset(): a read that lands after it is stale and dropped. */
  private generation = 0;

  constructor(deps: FetchDeps) {
    this.deps = deps;
  }

  ensure(item: ShelfItem): void {
    if (this.deps.lru.get(item.file_id) !== null || this.wanted.has(item.file_id)) {
      return;
    }
    this.wanted.add(item.file_id);
    const scope = this.deps.files && this.deps.scope ? this.deps.scope() : null;
    if (this.deps.files && scope) {
      void this.restore(this.deps.files, scope, item, this.generation);
      return;
    }
    this.enqueue(item);
  }

  private enqueue(item: ShelfItem): void {
    this.queue.push(item);
    this.pump();
  }

  /** A stored copy opens with no transfer; a miss queues the file as before. */
  private async restore(
    files: StoredFiles,
    scope: CachedFileScope,
    item: ShelfItem,
    generation: number,
  ): Promise<void> {
    this.restoring.set(item.file_id, item);
    const bytes = await files.get(scope, item).catch(() => null);
    if (generation !== this.generation) {
      return;
    }
    this.restoring.delete(item.file_id);
    if (bytes === null) {
      this.enqueue(item);
      return;
    }
    this.finish(item, bytes);
  }

  pump(): void {
    while (this.inFlight.size < MAX_TRANSFERS && this.queue.length > 0) {
      const item = this.queue.shift();
      if (!item) {
        return;
      }
      const req = newReqId();
      const kept = this.partials.take(item);
      const transfer: Transfer = { item, parts: kept?.parts ?? [], fromPart: kept?.fromPart };
      // Registered before sending: a host that answers inside the send
      // (the fake one does) would otherwise race its own registration.
      this.inFlight.set(req, transfer);
      if (!this.deps.send(buildShelfGet(req, item.file_id, transfer.fromPart))) {
        this.inFlight.delete(req);
        this.wanted.delete(item.file_id);
        this.partials.keep(item, transfer.parts);
        // The link refused the request: the viewer shows why, and Retry can resume.
        this.deps.onFailed?.(item.file_id, `Couldn't load ${item.name}.`);
      } else if (transfer.parts.length > 0) {
        this.reportProgress(item.file_id, transfer.parts);
      }
    }
  }

  /** The viewer's progress line: bytes so far, nothing when none arrived. */
  private reportProgress(fileId: string, parts: PartEntry[]): void {
    const got = receivedBytes(parts);
    if (got > 0) {
      this.deps.onProgress?.(fileId, got);
    }
  }

  /** True when the frame belonged to a transfer here. */
  handlePart(part: FilePart): boolean {
    const transfer = this.inFlight.get(part.req);
    if (!transfer || transfer.item.file_id !== part.file_id) {
      return false;
    }
    if (transfer.fromPart !== undefined) {
      // A host that answers from part 0 again restarted the file: begin afresh.
      if (part.part !== transfer.fromPart) {
        transfer.parts = [];
      }
      transfer.fromPart = undefined;
    }
    transfer.parts.push({ part: part.part, data: part.data });
    if (!part.last) {
      this.reportProgress(part.file_id, transfer.parts);
      return true;
    }
    this.inFlight.delete(part.req);
    const bytes = joinParts(transfer.parts);
    this.finish(transfer.item, bytes);
    this.remember(transfer.item, bytes);
    this.pump();
    return true;
  }

  /** A file's bytes are here: show them, and the wait for it is over. */
  private finish(item: ShelfItem, bytes: Uint8Array): void {
    this.wanted.delete(item.file_id);
    this.partials.forget(item.file_id);
    // The blob carries the effective mime (preview.ts): a file the host
    // left as application/octet-stream keeps the type its extension
    // earned, so the viewer frame plays it instead of downloading it.
    const mime = resolveMime(item.mime, item.name) || item.mime;
    const url = this.deps.lru.put(item.file_id, bytes, mime);
    this.deps.onBlob(item.file_id, url, bytes);
  }

  /** Keep a downloaded file on the phone too; a refused store is no error. */
  private remember(item: ShelfItem, bytes: Uint8Array): void {
    const scope = this.deps.files && this.deps.scope ? this.deps.scope() : null;
    if (this.deps.files && scope) {
      void this.deps.files.put(scope, item, bytes).catch(() => false);
    }
  }

  /** True when the error answered one of this fetcher's requests. */
  handleError(error: ReplyError): boolean {
    if (error.req === null) {
      return false;
    }
    const transfer = this.inFlight.get(error.req);
    if (!transfer) {
      return false;
    }
    this.inFlight.delete(error.req);
    if (error.code === "busy") {
      this.partials.keep(transfer.item, transfer.parts);
      const timer = globalThis.setTimeout(() => {
        this.timers.delete(timer);
        this.queue.unshift(transfer.item);
        this.pump();
      }, BUSY_RETRY_MS);
      this.timers.add(timer);
    } else {
      // not_found and forbidden: asking again changes nothing.
      this.wanted.delete(transfer.item.file_id);
      this.partials.forget(transfer.item.file_id);
      this.deps.onFailed?.(transfer.item.file_id, `Couldn't load ${transfer.item.name}.`);
    }
    this.pump();
    return true;
  }

  /** The files a reconnect must ask for again: queued, restoring and in flight. */
  suspendedItems(): ShelfItem[] {
    const items = [...this.queue, ...this.restoring.values()];
    for (const transfer of this.inFlight.values()) {
      items.push(transfer.item);
    }
    return items;
  }

  /** The file is gone or changed: its kept parts go too. No id drops them all. */
  forget(fileId?: string): void {
    if (fileId === undefined) this.partials.clear();
    else this.partials.forget(fileId);
  }

  /** A new connection (hello) invalidates every request in flight. */
  reset(): void {
    this.generation += 1;
    this.queue.length = 0;
    this.restoring.clear();
    for (const transfer of this.inFlight.values()) {
      this.partials.keep(transfer.item, transfer.parts);
    }
    this.inFlight.clear();
    this.wanted.clear();
    for (const timer of this.timers) {
      globalThis.clearTimeout(timer);
    }
    this.timers.clear();
  }
}

/** The one request the shelf sends for a whole list. */
export function shelfListRequest(req: string, key: ShelfKey): string {
  return key === null ? buildShelfList(req) : buildShelfList(req, key);
}

/** Bounded localStorage key for the offline shelf metadata and UTF-8 previews. */
export const OFFLINE_KEY = "canopy.remote.offline-shelf.v1";
/** Strict 1 MiB cap for the serialized offline shelf payload. */
export const MAX_OFFLINE_SHELF_BYTES = 1_048_576;
/** Maximum size per persisted item / preview (128 KiB). */
export const OFFLINE_ITEM_BYTES = 131_072;

export interface OfflineStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface OfflineShelfData {
  items: ShelfItem[];
  previews: Map<string, string>;
  draft: PromptDraft | null;
}

interface StoredOfflineEntry {
  item: ShelfItem;
  preview?: string;
}

interface StoredOfflinePayload {
  v: 1;
  entries: StoredOfflineEntry[];
  draft?: PromptDraft;
}

const utf8Encoder = new TextEncoder();

function utf8Bytes(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function defaultOfflineStorage(): OfflineStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveOfflineStorage(storage: OfflineStorage | null | undefined): OfflineStorage | null {
  return storage === undefined ? defaultOfflineStorage() : storage;
}

function sanitizeOfflineItem(item: unknown): ShelfItem | null {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return null;
  }
  const raw = item as Partial<ShelfItem>;
  if (typeof raw.file_id !== "string" || raw.file_id === "") {
    return null;
  }
  if (typeof raw.name !== "string" || typeof raw.mime !== "string" || typeof raw.from !== "string") {
    return null;
  }
  if (typeof raw.size !== "number" || !Number.isFinite(raw.size) || raw.size < 0 || raw.size > OFFLINE_ITEM_BYTES) {
    return null;
  }
  const sessionId = raw.session_id === null || typeof raw.session_id === "string" ? raw.session_id : null;
  const createdAt = typeof raw.created_at === "number" && Number.isFinite(raw.created_at) ? raw.created_at : 0;
  return {
    file_id: raw.file_id,
    session_id: sessionId === "" ? null : sessionId,
    name: raw.name,
    mime: raw.mime,
    size: raw.size,
    caption: typeof raw.caption === "string" && raw.caption !== "" ? raw.caption : null,
    from: raw.from,
    created_at: createdAt,
    ...(typeof raw.path === "string" && raw.path !== "" ? { path: raw.path } : {}),
    ...(typeof raw.origin === "string" && raw.origin !== "" ? { origin: raw.origin } : {}),
  };
}

function sanitizePreview(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) {
    return undefined;
  }
  const trimmed = raw.trimStart().toLowerCase();
  if (trimmed.startsWith("blob:") || trimmed.startsWith("data:")) {
    return undefined;
  }
  if (/^(bearer|basic)\s+/i.test(raw.trim()) || /\bgh[opusr]_[A-Za-z0-9_]{16,}|\bcr_session=/.test(raw)) {
    return undefined;
  }
  if (utf8Bytes(raw) > OFFLINE_ITEM_BYTES) {
    return undefined;
  }
  return raw;
}

function readDraftFromOfflineStore(store: OfflineStorage): string | null {
  try {
    return store.getItem(DRAFT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function sanitizeDraft(
  draft: PromptDraft | null | undefined,
  store: OfflineStorage,
  allowSessionFallback: boolean,
): PromptDraft | undefined {
  const candidate =
    draft === undefined
      ? parseStoredDraft(readDraftFromOfflineStore(store)) ??
        (allowSessionFallback ? parseStoredDraft(readRawDraft()) : null)
      : draft === null
        ? null
        : parseStoredDraft(JSON.stringify(draft));
  if (!candidate) {
    return undefined;
  }
  if (
    candidate.sections.length === 0 &&
    candidate.skills.length === 0 &&
    !candidate.preset &&
    !candidate.project
  ) {
    return undefined;
  }
  return candidate;
}

function serializePayload(entries: StoredOfflineEntry[], draft?: PromptDraft): string {
  const payload: StoredOfflinePayload = draft ? { v: 1, entries, draft } : { v: 1, entries };
  return JSON.stringify(payload);
}

/**
 * Persist lightweight shelf metadata, UTF-8 text previews, and the active
 * prompt draft under OFFLINE_KEY within MAX_OFFLINE_SHELF_BYTES. Oldest
 * items are evicted FIFO; QuotaExceededError keeps the prior value intact.
 */
export function saveOfflineShelf(
  items: ShelfItem[],
  previews: ReadonlyMap<string, string> = new Map(),
  draft?: PromptDraft | null,
  storage?: OfflineStorage | null,
): boolean {
  const store = resolveOfflineStorage(storage);
  if (!store) {
    return false;
  }
  const entries: StoredOfflineEntry[] = [];
  for (const item of items) {
    const clean = sanitizeOfflineItem(item);
    if (!clean) {
      continue;
    }
    const kind = previewKind(clean.mime, clean.name);
    const rawPreview = kind === "text" || kind === "markdown" ? previews.get(clean.file_id) : undefined;
    const preview = sanitizePreview(rawPreview);
    const entry: StoredOfflineEntry = preview === undefined ? { item: clean } : { item: clean, preview };
    if (utf8Bytes(JSON.stringify(entry)) > OFFLINE_ITEM_BYTES) {
      const metaOnly: StoredOfflineEntry = { item: clean };
      if (utf8Bytes(JSON.stringify(metaOnly)) <= OFFLINE_ITEM_BYTES) {
        entries.push(metaOnly);
      }
      continue;
    }
    entries.push(entry);
  }
  entries.sort((a, b) => a.item.created_at - b.item.created_at);

  const cleanDraft = sanitizeDraft(draft, store, storage === undefined);
  let serialized = serializePayload(entries, cleanDraft);
  while (utf8Bytes(serialized) > MAX_OFFLINE_SHELF_BYTES && entries.length > 0) {
    entries.shift();
    serialized = serializePayload(entries, cleanDraft);
  }
  if (utf8Bytes(serialized) > MAX_OFFLINE_SHELF_BYTES) {
    serialized = serializePayload([], undefined);
  }
  try {
    store.setItem(OFFLINE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

/** Hydrate cached shelf metadata, UTF-8 previews, and any saved draft. */
export function loadOfflineShelf(storage?: OfflineStorage | null): OfflineShelfData {
  const empty: OfflineShelfData = { items: [], previews: new Map(), draft: null };
  const store = resolveOfflineStorage(storage);
  if (!store) {
    return empty;
  }
  let raw: string | null = null;
  try {
    raw = store.getItem(OFFLINE_KEY);
  } catch {
    return empty;
  }
  if (!raw) {
    return empty;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return empty;
  }
  const record = parsed as Partial<StoredOfflinePayload>;
  if (record.v !== 1 || !Array.isArray(record.entries)) {
    return empty;
  }
  const items: ShelfItem[] = [];
  const previews = new Map<string, string>();
  for (const entry of record.entries) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const row = entry as Partial<StoredOfflineEntry>;
    const clean = sanitizeOfflineItem(row.item);
    if (!clean) {
      continue;
    }
    items.push(clean);
    const preview = sanitizePreview(row.preview);
    if (preview !== undefined) {
      previews.set(clean.file_id, preview);
    }
  }
  const draft = record.draft ? parseStoredDraft(JSON.stringify(record.draft)) : null;
  return { items, previews, draft };
}
