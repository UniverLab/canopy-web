// SPDX-License-Identifier: Apache-2.0
// The PDF reader behind the shelf viewer. Android browsers do not show a
// PDF inside a frame, so the app draws the pages itself: pdf.js renders
// each page onto its own canvas, stacked vertically and fitted to the
// width of the screen, at the screen's pixel density. Pages are drawn as
// they come near the viewport and released once they are two screens
// away, so a long document does not hold a phone's memory. The document
// only ever gets pixels: no scripts, no annotations or links, no network
// (the worker and the font data come from this app's own origin). This
// module is a lazy chunk: the viewer imports it only when a PDF opens.

import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import "./shelf-pdf.css";

/** The one string only this chunk ships; the bundle test partitions by it. */
export const PDF_READER_MARKER = "canopy-pdf-reader";

// The worker is this app's own file: pdf.js never fetches code elsewhere.
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 24;
const TAP_SLOP_PX = 10;
const SETTLE_MS = 150;
const MAX_PIXEL_RATIO = 3;
/** A canvas never holds more pixels than this, so a zoomed page stays within a phone's memory. */
const MAX_CANVAS_PIXELS = 16_000_000;
/** Pages within one screen of the viewport are drawn. */
const DRAW_SCREENS = 1;
/** Pages more than two screens away are released. */
const RELEASE_SCREENS = 2;
const FALLBACK_WIDTH = 360;
const PASSWORD_REASON = "This PDF needs a password.";
const DAMAGED_REASON = "This PDF is damaged.";

interface PageSlot {
  readonly el: HTMLElement;
  canvas: HTMLCanvasElement | null;
  page: PDFPageProxy | null;
  task: RenderTask | null;
  /** The zoom revision the canvas was drawn at, -1 when nothing is drawn. */
  drawn: number;
  /** Bumped on release, so a draw that finishes late knows to stop. */
  gen: number;
  busy: boolean;
  /** The page size in points (the base size until the page is read). */
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface Tap extends Point {
  t: number;
}

/** The reason a document could not be opened, shown on the download card. */
function reasonFor(err: unknown): string {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "PasswordException" ? PASSWORD_REASON : DAMAGED_REASON;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * A scrolling, zoomable stack of PDF pages inside `root`. `open` reads the
 * bytes; `destroy` frees the document and every canvas. A failure calls
 * `onFail` with the reason and leaves nothing behind.
 */
export class PdfReader {
  private readonly root: HTMLElement;
  private readonly onFail: (reason: string) => void;
  private readonly scroller: HTMLElement;
  private readonly stack: HTMLElement;
  private readonly count: HTMLElement;
  private task: PDFDocumentLoadingTask | null = null;
  private doc: PDFDocumentProxy | null = null;
  private slots: PageSlot[] = [];
  private baseWidth = 1;
  private baseHeight = 1;
  private zoom = MIN_ZOOM;
  private revision = 0;
  private closed = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private frame = 0;
  /** Draws pages inside one screen of the viewport; `visible` tracks them. */
  private drawWatch: IntersectionObserver | null = null;
  /** Releases pages once they leave two screens of the viewport. */
  private keepWatch: IntersectionObserver | null = null;
  private readonly visible = new Set<number>();
  private readonly pointers = new Map<number, Point>();
  private pinchDist = 0;
  private pinchZoom = MIN_ZOOM;
  private tap: Tap | null = null;
  private lastTap: Tap | null = null;

  constructor(root: HTMLElement, onFail: (reason: string) => void) {
    this.root = root;
    this.onFail = onFail;
    root.dataset.pdfReader = PDF_READER_MARKER;
    root.dataset.zoom = String(this.zoom);
    this.scroller = document.createElement("div");
    this.scroller.className = "pdf-scroll";
    this.stack = document.createElement("div");
    this.stack.className = "pdf-pages";
    this.scroller.append(this.stack);
    this.count = document.createElement("span");
    this.count.className = "pdf-count";
    this.count.setAttribute("aria-live", "polite");
    root.append(this.scroller, this.count);
    this.scroller.addEventListener("scroll", this.onScroll, { passive: true });
    this.scroller.addEventListener("pointerdown", this.onPointerDown);
    this.scroller.addEventListener("pointermove", this.onPointerMove);
    this.scroller.addEventListener("pointerup", this.onPointerUp);
    this.scroller.addEventListener("pointercancel", this.onPointerUp);
    window.addEventListener("resize", this.onResize);
  }

  /** Read the bytes, open the document and lay out its pages. */
  async open(blob: Blob): Promise<void> {
    let doc: PDFDocumentProxy;
    try {
      const data = new Uint8Array(await blob.arrayBuffer());
      const task = pdfjs.getDocument({
        data,
        enableXfa: false,
        disableAutoFetch: true,
        cMapUrl: "/pdfjs/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: "/pdfjs/standard_fonts/",
      });
      this.task = task;
      doc = await task.promise;
    } catch (err) {
      this.fail(reasonFor(err));
      return;
    }
    if (this.closed) {
      this.freeTask();
      return;
    }
    this.doc = doc;
    try {
      await this.layout(doc);
    } catch (err) {
      this.fail(reasonFor(err));
      return;
    }
    if (!this.closed) {
      this.redrawVisible();
    }
  }

  /** Free the document, cancel renders and empty the root. Safe to repeat. */
  destroy(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.frame !== 0) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    window.removeEventListener("resize", this.onResize);
    this.unwatch();
    for (const slot of this.slots) {
      this.release(slot);
    }
    this.slots = [];
    this.visible.clear();
    this.doc = null;
    this.freeTask();
    this.root.replaceChildren();
  }

  /** Stop the observers that draw and release pages. */
  private unwatch(): void {
    this.drawWatch?.disconnect();
    this.keepWatch?.disconnect();
    this.drawWatch = null;
    this.keepWatch = null;
  }

  /**
   * Draw a page when it comes within one screen of the viewport, and release
   * it once it is more than two screens away. The observers report the
   * crossings; the scroll position is never read to decide.
   */
  private watchSlots(): void {
    if (this.closed) {
      return;
    }
    this.unwatch();
    this.visible.clear();
    const root = this.scroller;
    this.drawWatch = new IntersectionObserver((entries) => this.onDrawEntries(entries), {
      root,
      rootMargin: `${DRAW_SCREENS * 100}% 0px`,
    });
    this.keepWatch = new IntersectionObserver((entries) => this.onKeepEntries(entries), {
      root,
      rootMargin: `${RELEASE_SCREENS * 100}% 0px`,
    });
    for (const slot of this.slots) {
      this.drawWatch.observe(slot.el);
      this.keepWatch.observe(slot.el);
    }
  }

  private indexOf(el: Element): number {
    return Number((el as HTMLElement).dataset.page) - 1;
  }

  private onDrawEntries(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const index = this.indexOf(entry.target);
      if (entry.isIntersecting) {
        this.visible.add(index);
        void this.draw(index);
      } else {
        this.visible.delete(index);
      }
    }
  }

  private onKeepEntries(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const slot = this.slots[this.indexOf(entry.target)];
      if (slot && !entry.isIntersecting) {
        this.release(slot);
      }
    }
  }

  /** Draw every page now in view, at the current zoom. */
  private redrawVisible(): void {
    if (this.closed) {
      return;
    }
    for (const index of this.visible) {
      void this.draw(index);
    }
    this.updateCount(this.nearestIndex());
  }

  /** Destroying the loading task frees the document with it. */
  private freeTask(): void {
    const task = this.task;
    this.task = null;
    if (task) {
      void task.destroy();
    }
  }

  private fail(reason: string): void {
    if (this.closed) {
      return;
    }
    this.destroy();
    this.onFail(reason);
  }

  private async layout(doc: PDFDocumentProxy): Promise<void> {
    const first = await doc.getPage(1);
    const size = first.getViewport({ scale: 1 });
    this.baseWidth = size.width;
    this.baseHeight = size.height;
    first.cleanup();
    this.slots = [];
    const els: HTMLElement[] = [];
    for (let i = 0; i < doc.numPages; i += 1) {
      const el = document.createElement("div");
      el.className = "pdf-page";
      el.dataset.page = String(i + 1);
      this.slots.push({
        el,
        canvas: null,
        page: null,
        task: null,
        drawn: -1,
        gen: 0,
        busy: false,
        width: size.width,
        height: size.height,
      });
      els.push(el);
    }
    this.stack.replaceChildren(...els);
    this.sizeSlots();
    this.watchSlots();
    this.updateCount(0);
  }

  /** The width a page fits at zoom 1, in CSS pixels. */
  private fitWidth(): number {
    return this.scroller.clientWidth || FALLBACK_WIDTH;
  }

  /** Every placeholder takes its page's size at the current zoom. */
  private sizeSlots(): void {
    for (const slot of this.slots) {
      this.sizeSlot(slot);
    }
  }

  /** A placeholder, and any canvas in it, at the current zoom. */
  private sizeSlot(slot: PageSlot): void {
    const width = this.fitWidth() * this.zoom;
    const height = slot.height * (width / slot.width);
    slot.el.style.width = `${width}px`;
    slot.el.style.height = `${height}px`;
    if (slot.canvas) {
      slot.canvas.style.width = `${width}px`;
      slot.canvas.style.height = `${height}px`;
    }
  }

  /** The page whose middle is nearest the middle of the view. */
  private nearestIndex(): number {
    const centre = this.scroller.scrollTop + (this.scroller.clientHeight || 1) / 2;
    let nearest = 0;
    let best = Number.POSITIVE_INFINITY;
    this.slots.forEach((slot, index) => {
      const gap = Math.abs(slot.el.offsetTop + slot.el.offsetHeight / 2 - centre);
      if (gap < best) {
        best = gap;
        nearest = index;
      }
    });
    return nearest;
  }

  private updateCount(index: number): void {
    this.count.textContent = `${index + 1} / ${this.slots.length}`;
  }

  /** Render one page at the current zoom, unless it already is. */
  private async draw(index: number): Promise<void> {
    const slot = this.slots[index];
    const doc = this.doc;
    if (!slot || !doc || slot.busy || slot.drawn === this.revision) {
      return;
    }
    slot.busy = true;
    const gen = slot.gen;
    const rev = this.revision;
    try {
      const page = await doc.getPage(index + 1);
      if (this.closed || gen !== slot.gen) {
        page.cleanup();
        return;
      }
      slot.page = page;
      const size = page.getViewport({ scale: 1 });
      slot.width = size.width;
      slot.height = size.height;
      const view = page.getViewport({ scale: this.bitmapScale(size) });
      const canvas = this.canvasOf(slot);
      canvas.width = Math.floor(view.width);
      canvas.height = Math.floor(view.height);
      this.sizeSlot(slot);
      const context = canvas.getContext("2d");
      if (!context) {
        return;
      }
      slot.task = page.render({ canvas, canvasContext: context, viewport: view });
      await slot.task.promise;
      slot.task = null;
      slot.drawn = rev;
    } catch (err) {
      if (!this.closed && !this.isCancelled(err)) {
        this.fail(DAMAGED_REASON);
      }
    } finally {
      slot.busy = false;
    }
  }

  /**
   * The render scale: the CSS fit at the current zoom, times the screen's
   * pixel density, lowered when the canvas would exceed MAX_CANVAS_PIXELS.
   */
  private bitmapScale(size: { width: number; height: number }): number {
    const cssScale = (this.fitWidth() * this.zoom) / size.width;
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    const scale = cssScale * ratio;
    const pixels = size.width * size.height * scale * scale;
    return pixels > MAX_CANVAS_PIXELS ? scale * Math.sqrt(MAX_CANVAS_PIXELS / pixels) : scale;
  }

  private canvasOf(slot: PageSlot): HTMLCanvasElement {
    if (!slot.canvas) {
      slot.canvas = document.createElement("canvas");
      slot.canvas.className = "pdf-canvas";
      slot.el.append(slot.canvas);
    }
    return slot.canvas;
  }

  /** Give a far page's canvas and its pdf.js resources back. */
  private release(slot: PageSlot): void {
    if (slot.drawn < 0 && !slot.task && !slot.canvas) {
      return;
    }
    slot.gen += 1;
    slot.task?.cancel();
    slot.task = null;
    slot.drawn = -1;
    slot.page?.cleanup();
    slot.page = null;
    if (slot.canvas) {
      slot.canvas.width = 0;
      slot.canvas.height = 0;
    }
  }

  private isCancelled(err: unknown): boolean {
    return (err as { name?: unknown } | null)?.name === "RenderingCancelledException";
  }

  /** Zoom to `next`, keeping the middle of the view on the same spot. */
  private setZoom(next: number): void {
    const zoom = clamp(next, MIN_ZOOM, MAX_ZOOM);
    if (zoom === this.zoom) {
      return;
    }
    const ratio = zoom / this.zoom;
    const scroller = this.scroller;
    const midY = scroller.scrollTop + scroller.clientHeight / 2;
    const midX = scroller.scrollLeft + scroller.clientWidth / 2;
    this.zoom = zoom;
    this.root.dataset.zoom = String(zoom);
    this.revision += 1;
    for (const slot of this.slots) {
      slot.task?.cancel();
    }
    this.sizeSlots();
    scroller.scrollTop = midY * ratio - scroller.clientHeight / 2;
    scroller.scrollLeft = midX * ratio - scroller.clientWidth / 2;
    this.scheduleSettle();
  }

  /** Re-draw at the final zoom once the pinch or double tap has settled. */
  private scheduleSettle(): void {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
    }
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.redrawVisible();
    }, SETTLE_MS);
  }

  private toggleZoom(): void {
    this.setZoom(this.zoom > MIN_ZOOM ? MIN_ZOOM : DOUBLE_TAP_ZOOM);
  }

  private onScroll = (): void => {
    if (this.frame !== 0) {
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.updateCount(this.nearestIndex());
    });
  };

  private onResize = (): void => {
    this.revision += 1;
    this.sizeSlots();
    this.scheduleSettle();
  };

  private onPointerDown = (ev: PointerEvent): void => {
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size === 1) {
      this.tap = { x: ev.clientX, y: ev.clientY, t: Date.now() };
    } else if (this.pointers.size === 2) {
      this.tap = null;
      const [a, b] = [...this.pointers.values()];
      if (a && b) {
        this.pinchDist = distance(a, b);
        this.pinchZoom = this.zoom;
      }
    }
  };

  private onPointerMove = (ev: PointerEvent): void => {
    if (!this.pointers.has(ev.pointerId)) {
      return;
    }
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      if (a && b && this.pinchDist > 0) {
        this.setZoom(this.pinchZoom * (distance(a, b) / this.pinchDist));
      }
      return;
    }
    const start = this.tap;
    if (start && distance(start, { x: ev.clientX, y: ev.clientY }) > TAP_SLOP_PX) {
      this.tap = null;
    }
  };

  private onPointerUp = (ev: PointerEvent): void => {
    if (!this.pointers.delete(ev.pointerId)) {
      return;
    }
    const tap = this.tap;
    if (this.pointers.size > 0 || !tap || ev.type === "pointercancel") {
      this.tap = null;
      return;
    }
    this.tap = null;
    const previous = this.lastTap;
    this.lastTap = null;
    const quick = previous !== null && tap.t - previous.t < DOUBLE_TAP_MS;
    if (quick && previous && distance(previous, tap) <= DOUBLE_TAP_PX) {
      this.toggleZoom();
    } else {
      this.lastTap = tap;
    }
  };
}
