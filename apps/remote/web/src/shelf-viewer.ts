// SPDX-License-Identifier: Apache-2.0
// The full-screen file viewer behind a Files sheet cell: wheel/pinch zoom
// on images, swipe or arrow keys to step through the shelf, a download
// link, a Delete button and Esc. What it shows follows the effective mime
// (preview.ts: the host's sniffed type, or the extension when the host
// says nothing): images in <img src="blob:…">, video in <video controls
// playsinline>, audio in <audio controls>, markdown as formatted text,
// HTML inside a sandboxed <iframe> with an opaque origin and no scripts,
// other text as text nodes, PDFs page by page through the lazy reader
// (shelf-pdf.ts), and everything else as a download card —
// and every download carries a blob URL with download=, never a tab.
// The HTML frame also carries a csp attribute blocking its network
// (inline styles and data: images still work); a file the browser
// cannot play or read falls back to the card through the error path.

import type { ShelfItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import { formatBytes, previewKind } from "./preview.js";
import type { PreviewKind } from "./preview.js";
import { createViewerDelete, deleteLabel, metaLine } from "./shelf-delete.js";
import type { DeleteSource } from "./shelf-delete.js";
import { paintMarkdown, paintText } from "./shelf-viewer-fill.js";
import type { PdfReader } from "./shelf-pdf.js";
import { createViewerAttach, type ShelfAttach } from "./shelf-viewer-attach.js";
import { ViewerDeleteLines, paintViewerDelete } from "./shelf-viewer-delete.js";
import { ViewerDownload } from "./shelf-viewer-download.js";

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const SWIPE_PX = 60;
const PDF_LOAD_FAILED = "The PDF reader failed to load.";

interface ViewerDeps {
  ensure: (item: ShelfItem) => void;
  blobUrl: (fileId: string) => string | null;
  blob: (fileId: string) => Blob | null;
  pin: (fileId: string) => void;
  unpin: (fileId: string) => void;
  onClose: () => void;
  onDelete: ((item: ShelfItem, source: DeleteSource) => void) | null;
  isDeletePending: (fileId: string) => boolean;
  /** The session side of "Attach to session"; absent outside a session. */
  attach?: ShelfAttach;
}

/**
 * The full-screen viewer: one image, zoomed with the wheel or a pinch,
 * stepped with a swipe or the arrow keys, downloaded through an
 * <a download> that only ever carries a blob URL.
 */
export class ShelfViewer {
  private readonly deps: ViewerDeps;
  private overlay: HTMLElement | null = null;
  private stage: HTMLElement | null = null;
  private img: HTMLImageElement | null = null;
  private video: HTMLVideoElement | null = null;
  private audio: HTMLAudioElement | null = null;
  private md: HTMLElement | null = null;
  private frame: HTMLIFrameElement | null = null;
  private text: HTMLElement | null = null;
  private card: HTMLElement | null = null;
  private note: HTMLElement | null = null;
  private kind: PreviewKind = "image";
  private shownFileId = "";
  private shownUrl: string | null = null;
  private title: HTMLElement | null = null;
  private caption: HTMLElement | null = null;
  private meta: HTMLElement | null = null;
  private counter: HTMLElement | null = null;
  private link: HTMLAnchorElement | null = null;
  private deleteBtn: HTMLButtonElement | null = null;
  private lines: ViewerDeleteLines | null = null;
  private attachSync: { sync: () => void } | null = null;
  /** Files Delete was tapped on since this viewer opened. */
  private tapped = new Set<string>();
  private prev: HTMLButtonElement | null = null;
  private next: HTMLButtonElement | null = null;
  private items: ShelfItem[] = [];
  private index = 0;
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private pinchScale = 1;
  private dragStart: { x: number; y: number; tx: number; ty: number } | null = null;
  private lastFocus: Element | null = null;
  private pdfRoot: HTMLElement | null = null;
  private pdfReader: PdfReader | null = null;
  private pdfToken = 0;
  private pdfSwipe: { x: number; y: number } | null = null;
  /** The wait for a file still downloading: the honeycomb and its progress. */
  private readonly download = new ViewerDownload();

  constructor(deps: ViewerDeps) {
    this.deps = deps;
  }

  get isOpen(): boolean {
    return this.overlay !== null && this.overlay.isConnected;
  }

  open(items: ShelfItem[], index: number, parent: HTMLElement): void {
    this.items = items;
    this.index = index;
    this.tapped.clear();
    this.lastFocus = document.activeElement;

    const overlay = document.createElement("div");
    overlay.className = "shelf-viewer";
    overlay.id = "shelf-viewer";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "File viewer");

    const stage = document.createElement("div");
    stage.className = "viewer-stage";
    const img = document.createElement("img");
    img.className = "viewer-img";
    img.id = "shelf-viewer-img";
    img.alt = "";
    const video = document.createElement("video");
    video.className = "viewer-video";
    video.id = "shelf-viewer-video";
    video.controls = true;
    (video as HTMLVideoElement & { playsInline: boolean }).playsInline = true;
    video.preload = "metadata";
    video.hidden = true;
    const audio = document.createElement("audio");
    audio.className = "viewer-audio";
    audio.id = "shelf-viewer-audio";
    audio.controls = true;
    audio.preload = "metadata";
    audio.hidden = true;
    const md = document.createElement("div");
    md.className = "viewer-md-wrap";
    md.id = "shelf-viewer-md";
    md.hidden = true;
    const frame = document.createElement("iframe");
    frame.className = "viewer-html";
    frame.id = "shelf-viewer-html";
    frame.setAttribute("sandbox", "");
    // Belt and braces behind the sandbox: no scripts, no storage, no
    // top navigation — and no network either, while inline styles and
    // embedded data: images keep working.
    frame.setAttribute(
      "csp",
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; " +
        "style-src-attr 'unsafe-inline'; style-src-elem 'unsafe-inline'",
    );
    frame.hidden = true;
    const text = document.createElement("pre");
    text.className = "viewer-text";
    text.id = "shelf-viewer-text";
    text.hidden = true;
    const card = document.createElement("div");
    card.className = "viewer-card";
    card.id = "shelf-viewer-card";
    card.hidden = true;
    const note = document.createElement("p");
    note.className = "viewer-note";
    note.id = "shelf-viewer-note";
    stage.append(img, video, audio, md, frame, text, card, note);

    const bar = document.createElement("div");
    bar.className = "viewer-bar";
    const prev = document.createElement("button");
    prev.type = "button";
    prev.id = "shelf-prev";
    prev.setAttribute("aria-label", "Previous file");
    prev.innerHTML = icon("chevronLeft");
    const captionBlock = document.createElement("div");
    captionBlock.className = "viewer-caption-block";
    const title = document.createElement("span");
    title.className = "viewer-name";
    title.id = "shelf-name";
    const caption = document.createElement("span");
    caption.className = "viewer-caption";
    caption.id = "shelf-caption";
    caption.hidden = true;
    const meta = document.createElement("span");
    meta.className = "viewer-meta";
    meta.id = "shelf-meta";
    captionBlock.append(title, caption, meta);
    const counter = document.createElement("span");
    counter.className = "viewer-count";
    counter.id = "shelf-count";
    const next = document.createElement("button");
    next.type = "button";
    next.id = "shelf-next";
    next.setAttribute("aria-label", "Next file");
    next.innerHTML = icon("chevronRight");
    const link = document.createElement("a");
    link.className = "viewer-download";
    link.id = "shelf-download";
    link.textContent = "Download";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "viewer-close";
    close.id = "shelf-viewer-close";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = icon("x");
    bar.append(prev, captionBlock, counter, next, link, close);
    const onTap = this.deps.onDelete ? (item: ShelfItem) => this.tapDelete(item) : null;
    this.deleteBtn = createViewerDelete(bar, close, () => this.items[this.index], onTap);
    this.attachSync = this.deps.attach
      ? createViewerAttach(link, () => this.items[this.index] ?? null, this.deps.attach, () => this.close())
      : null;

    overlay.append(stage, bar);
    this.lines = new ViewerDeleteLines(overlay, bar);
    parent.append(overlay);

    this.overlay = overlay;
    this.stage = stage;
    this.img = img;
    this.video = video;
    this.audio = audio;
    this.md = md;
    this.frame = frame;
    this.text = text;
    this.card = card;
    this.note = note;
    this.title = title;
    this.caption = caption;
    this.meta = meta;
    this.counter = counter;
    this.link = link;
    this.prev = prev;
    this.next = next;

    stage.addEventListener("wheel", this.onWheel, { passive: false });
    stage.addEventListener("pointerdown", this.onPointerDown);
    stage.addEventListener("pointermove", this.onPointerMove);
    stage.addEventListener("pointerup", this.onPointerUp);
    stage.addEventListener("pointercancel", this.onPointerUp);
    stage.addEventListener("dblclick", this.onReset);
    prev.addEventListener("click", () => this.go(-1));
    next.addEventListener("click", () => this.go(1));
    close.addEventListener("click", () => this.close());
    img.addEventListener("error", () => this.onMediaError());
    video.addEventListener("error", () => this.onMediaError());
    audio.addEventListener("error", () => this.onMediaError());

    this.render();
    close.focus();
  }

  close(): void {
    const overlay = this.overlay;
    if (this.shownFileId !== "") {
      this.deps.unpin(this.shownFileId);
    }
    this.closePdf();
    this.download.cancel();
    this.clearMedia();
    this.overlay = null;
    this.stage = null;
    this.img = null;
    this.video = null;
    this.audio = null;
    this.md = null;
    this.frame = null;
    this.text = null;
    this.card = null;
    this.note = null;
    this.shownFileId = "";
    this.shownUrl = null;
    this.title = null;
    this.caption = null;
    this.meta = null;
    this.counter = null;
    this.link = null;
    this.deleteBtn = null;
    this.lines = null;
    this.attachSync = null;
    this.tapped.clear();
    this.prev = null;
    this.next = null;
    this.pointers.clear();
    overlay?.remove();
    const focus = this.lastFocus as HTMLElement | null;
    this.lastFocus = null;
    if (focus && focus.isConnected) {
      focus.focus();
    }
    this.deps.onClose();
  }

  go(delta: number): void {
    if (this.items.length === 0) {
      return;
    }
    this.index = (this.index + delta + this.items.length) % this.items.length;
    this.lines?.setError(null);
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.render();
  }

  /** The shelf changed: the same file stays (no render), or the viewer closes. */
  setItems(items: ShelfItem[]): void {
    if (items.length === 0) {
      this.close();
      return;
    }
    const current = this.items[this.index]?.file_id ?? "";
    const found = items.findIndex((item) => item.file_id === current);
    if (found < 0) {
      // The file is gone: never the neighbour. Removals settle first, so
      // this silent close is for a list that dropped the file some other way.
      this.close();
      return;
    }
    this.items = items;
    this.index = found;
    // No render for the same file, so a playing video keeps playing.
    const item = items[found];
    if (item) this.renderChrome(item, this.deps.blobUrl(item.file_id));
  }

  current(): { fileId: string; tapped: boolean; label: string } | null {
    const item = this.items[this.index];
    if (!this.overlay || !item) {
      return null;
    }
    return { fileId: item.file_id, tapped: this.tapped.has(item.file_id), label: deleteLabel(item) };
  }

  setError(text: string | null): void {
    this.lines?.setError(text);
  }

  private tapDelete(item: ShelfItem): void {
    this.tapped.add(item.file_id);
    this.lines?.setError(null);
    this.deps.onDelete?.(item, "viewer");
  }

  /** A blob arrived: show it if the viewer is on that file. */
  applyBlob(fileId: string): void {
    if (this.items[this.index]?.file_id === fileId) {
      this.download.done();
      this.render();
    }
  }

  /** Bytes of the file on screen so far: the honeycomb fills to the share. */
  applyDownloadProgress(fileId: string, got: number): void {
    if (this.items[this.index]?.file_id === fileId) {
      this.download.progress(got);
    }
  }

  /** The file on screen will not arrive: the honeycomb stalls under the reason. */
  applyDownloadFailed(fileId: string, text: string): void {
    if (this.items[this.index]?.file_id === fileId) {
      this.download.fail(text);
    }
  }

  setDeletePending(fileId: string, pending: boolean): void {
    if (this.items[this.index]?.file_id === fileId) {
      paintViewerDelete(this.deleteBtn, pending);
    }
  }

  /** A media element failed: fall back to the download card. */
  private onMediaError(): void {
    const item = this.items[this.index];
    const url = item ? this.deps.blobUrl(item.file_id) : null;
    if (!item || url === null || !this.card) {
      return;
    }
    this.hideAll();
    if (this.note) {
      this.note.hidden = true;
    }
    this.kind = "card";
    if (this.stage) {
      this.stage.dataset.kind = "card";
    }
    this.fillCard(item, url);
  }

  /** Stop playback and drop iframe content before a switch or close. */
  private clearMedia(): void {
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
    }
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
    }
    if (this.frame) {
      this.frame.removeAttribute("src");
    }
  }

  /** Free the PDF reader and its document, if one is open. */
  private closePdf(): void {
    this.pdfToken += 1;
    this.pdfReader?.destroy();
    this.pdfReader = null;
    this.pdfRoot?.remove();
    this.pdfRoot = null;
  }

  private hideAll(): void {
    this.closePdf();
    this.clearMedia();
    if (this.img) {
      this.img.removeAttribute("src");
      this.img.hidden = true;
    }
    if (this.video) {
      this.video.hidden = true;
    }
    if (this.audio) {
      this.audio.hidden = true;
    }
    if (this.md) {
      this.md.hidden = true;
    }
    if (this.frame) {
      this.frame.hidden = true;
    }
    if (this.text) {
      this.text.hidden = true;
    }
    if (this.card) {
      this.card.hidden = true;
    }
  }

  private render(): void {
    const item = this.items[this.index];
    if (
      !item ||
      !this.overlay ||
      !this.stage ||
      !this.img ||
      !this.video ||
      !this.audio ||
      !this.md ||
      !this.frame ||
      !this.text ||
      !this.card ||
      !this.note
    ) {
      return;
    }
    const kind = previewKind(item.mime, item.name);
    const url = this.deps.blobUrl(item.file_id);
    // The shelf changed under the file on screen — an arrival, a fresh
    // list, a reconnect — while the same blob is still cached: the media
    // keeps playing untouched and only the chrome follows the new list.
    if (item.file_id === this.shownFileId && url === this.shownUrl) {
      this.renderChrome(item, url);
      return;
    }
    if (this.shownFileId !== "" && this.shownFileId !== item.file_id) {
      this.deps.unpin(this.shownFileId);
    }
    this.deps.pin(item.file_id);
    this.kind = kind;
    this.shownFileId = item.file_id;
    this.shownUrl = url;
    this.stage.dataset.kind = kind;
    this.img.alt = item.name;
    if (url !== null) {
      this.download.cancel();
    }
    if (url === null) {
      this.hideAll();
      this.note.hidden = true;
      this.download.start(item, this.stage, this.deps.ensure);
      this.deps.ensure(item);
    } else if (kind === "image") {
      this.hideAll();
      this.img.src = url;
      this.img.hidden = false;
      this.note.hidden = true;
    } else if (kind === "video") {
      this.hideAll();
      this.video.src = url;
      this.video.hidden = false;
      this.note.hidden = true;
    } else if (kind === "audio") {
      this.hideAll();
      this.audio.src = url;
      this.audio.hidden = false;
      this.note.hidden = true;
    } else if (kind === "markdown") {
      this.hideAll();
      this.md.hidden = false;
      this.note.hidden = true;
      this.fillMarkdown(item);
    } else if (kind === "html") {
      this.hideAll();
      this.frame.src = url;
      this.frame.hidden = false;
      this.note.hidden = true;
    } else if (kind === "pdf") {
      this.hideAll();
      this.note.hidden = true;
      this.openPdf(item, url);
    } else if (kind === "text") {
      this.hideAll();
      this.text.hidden = false;
      this.note.hidden = true;
      this.fillText(item);
    } else {
      this.hideAll();
      this.note.hidden = true;
      this.fillCard(item, url);
    }
    this.renderChrome(item, url);
  }

  /** Name, caption, counter, download link and buttons follow the list. */
  private renderChrome(item: ShelfItem, url: string | null): void {
    if (this.img) {
      this.img.alt = item.name;
    }
    if (this.title) {
      this.title.textContent = item.name;
    }
    if (this.caption) {
      const cap = item.caption?.trim() ? item.caption : "";
      this.caption.textContent = cap;
      this.caption.hidden = !cap;
    }
    if (this.meta) {
      this.meta.textContent = metaLine(item);
    }
    if (this.counter) {
      this.counter.textContent = `${this.index + 1} / ${this.items.length}`;
    }
    if (this.link) {
      this.link.hidden = url === null;
      if (url === null) {
        this.link.removeAttribute("href");
      } else {
        this.link.href = url;
        this.link.download = item.name;
      }
    }
    paintViewerDelete(this.deleteBtn, this.deps.isDeletePending(item.file_id));
    this.attachSync?.sync();
    const many = this.items.length > 1;
    if (this.prev) {
      this.prev.hidden = !many;
    }
    if (this.next) {
      this.next.hidden = !many;
    }
    this.applyTransform();
  }

  /**
   * A PDF: the reader module loads only now, then draws the pages into a
   * root of its own. A failure, or a viewer that moved on meanwhile, is
   * handled here: the download card stays, with the reason on one line.
   */
  private openPdf(item: ShelfItem, url: string): void {
    const stage = this.stage;
    const blob = this.deps.blob(item.file_id);
    if (!stage || !blob) {
      this.showPdfCard(item, url, PDF_LOAD_FAILED);
      return;
    }
    const token = this.pdfToken;
    const root = document.createElement("div");
    root.className = "viewer-pdf";
    stage.append(root);
    this.pdfRoot = root;
    const fail = (reason: string): void => {
      if (token === this.pdfToken) {
        this.showPdfCard(item, url, reason);
      }
    };
    void import("./shelf-pdf.js").then(
      (module) => {
        if (token !== this.pdfToken) {
          return;
        }
        this.pdfReader = new module.PdfReader(root, fail);
        void this.pdfReader.open(blob);
      },
      () => fail(PDF_LOAD_FAILED),
    );
  }

  /** The download card, with the one line that says why it is shown. */
  private showPdfCard(item: ShelfItem, url: string, reason: string): void {
    this.closePdf();
    this.kind = "card";
    if (this.stage) {
      this.stage.dataset.kind = "card";
    }
    if (this.note) {
      this.note.hidden = false;
      this.note.textContent = reason;
    }
    this.fillCard(item, url);
  }

  private fillText(item: ShelfItem): void {
    const text = this.text;
    if (text) {
      paintText(text, this.deps.blob(item.file_id), () => this.text === text && this.shownFileId === item.file_id);
    }
  }

  private fillMarkdown(item: ShelfItem): void {
    const md = this.md;
    if (md) {
      paintMarkdown(md, this.deps.blob(item.file_id), () => this.md === md && this.shownFileId === item.file_id);
    }
  }

  /** Everything else: name, size, type and a blob download. */
  private fillCard(item: ShelfItem, url: string): void {
    const card = this.card;
    if (!card) {
      return;
    }
    const name = document.createElement("p");
    name.className = "viewer-card-name";
    name.textContent = item.name;
    const meta = document.createElement("p");
    meta.className = "viewer-card-meta";
    meta.textContent = `${formatBytes(item.size)} · ${item.mime === "" ? "unknown type" : item.mime}`;
    const link = document.createElement("a");
    link.className = "viewer-download";
    link.textContent = "Download";
    link.download = item.name;
    link.href = url;
    card.replaceChildren(name, meta, link);
    card.hidden = false;
  }

  private applyTransform(): void {
    if (this.img) {
      this.img.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    }
  }

  private zoom(next: number): void {
    this.scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    if (this.scale === 1) {
      this.tx = 0;
      this.ty = 0;
    }
    this.applyTransform();
  }

  private onReset = (): void => {
    if (this.kind !== "image") {
      return;
    }
    this.zoom(1);
  };

  private onWheel = (ev: WheelEvent): void => {
    if (this.kind !== "image") {
      return;
    }
    ev.preventDefault();
    this.zoom(this.scale * Math.exp(-ev.deltaY * 0.002));
  };

  private onPointerDown = (ev: PointerEvent): void => {
    if (this.download.owns(ev.target)) {
      return;
    }
    if (this.kind === "pdf") {
      this.onPdfDown(ev);
      return;
    }
    if (this.kind !== "image") {
      return;
    }
    if (ev.pointerType === "mouse" && ev.button !== 0) {
      return;
    }
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size === 2) {
      this.startPinch();
    } else {
      this.dragStart = { x: ev.clientX, y: ev.clientY, tx: this.tx, ty: this.ty };
    }
    ev.preventDefault();
  };

  private onPointerMove = (ev: PointerEvent): void => {
    if (!this.pointers.has(ev.pointerId)) {
      return;
    }
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      if (a && b && this.pinchDist > 0) {
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        this.zoom(this.pinchScale * (dist / this.pinchDist));
      }
      return;
    }
    const start = this.dragStart;
    if (!start) {
      return;
    }
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (this.scale > 1) {
      this.tx = start.tx + dx;
      this.ty = start.ty + dy;
      this.applyTransform();
    } else {
      // At 1x the drag is a swipe: the image follows the finger and
      // snaps back on release unless it crossed the threshold.
      this.tx = dx;
      this.ty = 0;
      this.applyTransform();
    }
  };

  /**
   * A PDF scrolls and zooms itself, vertical movement included; only a
   * sideways flick while it sits at fit width changes file.
   */
  private onPdfDown(ev: PointerEvent): void {
    this.pdfSwipe = ev.isPrimary ? { x: ev.clientX, y: ev.clientY } : null;
  }

  private onPdfUp(ev: PointerEvent): void {
    const start = this.pdfSwipe;
    this.pdfSwipe = null;
    if (!start || !ev.isPrimary || ev.type !== "pointerup" || this.pdfRoot?.dataset.zoom !== "1") {
      return;
    }
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
      this.go(dx < 0 ? 1 : -1);
    }
  }

  private onPointerUp = (ev: PointerEvent): void => {
    if (this.kind === "pdf") {
      this.onPdfUp(ev);
      return;
    }
    if (!this.pointers.delete(ev.pointerId)) {
      return;
    }
    if (this.pointers.size === 1) {
      const rest = [...this.pointers.values()][0];
      if (rest) {
        this.dragStart = { x: rest.x, y: rest.y, tx: this.tx, ty: this.ty };
      }
      this.pinchDist = 0;
      return;
    }
    if (this.pointers.size > 1) {
      this.startPinch();
      return;
    }
    const dx = this.tx;
    this.dragStart = null;
    this.pinchDist = 0;
    if (this.scale === 1) {
      this.tx = 0;
      this.ty = 0;
      if (Math.abs(dx) >= SWIPE_PX) {
        this.go(dx < 0 ? 1 : -1);
        return;
      }
    }
    this.applyTransform();
  };

  private startPinch(): void {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) {
      return;
    }
    this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    this.pinchScale = this.scale;
    this.dragStart = null;
  }
}
