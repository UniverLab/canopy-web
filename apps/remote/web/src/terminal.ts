// SPDX-License-Identifier: Apache-2.0
// The host PTY on the phone: an xterm.js terminal created once with the
// snapshot's cols and rows, then resized to the grid that fits this
// panel and asserted to the host — fitted exactly once. .term-host
// keeps xterm's natural pixel size and transform:scale(s) does the
// fitting; the surrounding .term-scale is the visual box (natural × s)
// and .term-fit holds it. The pane itself is the scroller
// (overflow:auto), so a wide session pans inside the terminal card and
// the page never scrolls sideways. The +/− buttons resize the PTY by a
// step of columns, output follows the bottom unless the user scrolled
// up, and tapping the terminal focuses xterm's hidden textarea so the
// soft keyboard opens and typed characters come back through onData as
// input.
//
// The fitted scale is paneWidth / terminalWidth while the normal buffer
// is active; a fullscreen app switches xterm to the alternate buffer, and
// then the whole frame — every row and column — fits the panel with
// min(panelW/naturalW, panelH/naturalH) and follow-bottom switches off
// until the app exits back to the shell. The scale always measures the
// real .xterm-screen, never the .xterm wrapper. The terminal fits its
// panel on open, on panel resize and on buffer change. Every refit
// anchors the pane at scrollLeft 0, so the line start stays visible and a
// stale scroll never clips the left edge.
//
// The grid is computed from the panel (ownedSize): the local terminal is
// resized to it and always width-fitted, so the columns fill the panel at
// every size.

import { AltScroll } from "./terminal-alt-scroll.js";
import { openPhoneKeyboard } from "./phone-keyboard.js";
import { AppCursorTracker } from "./terminal-app-cursor.js";
import { BracketedPasteTracker } from "./terminal-bracketed.js";
import { GuestSelect } from "./terminal-guest-select.js";
import { ownedSizeOf, rowsForFit } from "./terminal-grid-fit.js";
import type { GridGeometry } from "./terminal-grid-fit.js";
import { terminalFontGate } from "./terminal-font.js";
import type { TerminalFactory, TerminalHandle } from "./terminal-handle.js";
import {
  classifyTouchGesture,
  computeFitScale,
  flingVelocity,
  shouldStartFling,
  splitTouchScroll,
} from "./terminal-geometry.js";
import { Fling } from "./terminal-fling.js";
import type { FlingSample, TermSize, TouchGestureKind } from "./terminal-geometry.js";
import { swipeHoldsSize } from "./swipe-lock.js";

// Re-exported from the split modules so the terminal keeps one import.
export {
  FLING_CARRY_MAX,
  FLING_MAX_PX_PER_MS,
  FLING_START_PX_PER_MS,
  FLING_STOP_PX_PER_MS,
  FLING_TIME_CONSTANT_MS,
  FLING_WINDOW_MS,
  MIN_GLYPH_PX,
  OWNED_HARD_MAX_COLS,
  OWNED_MAX_COLS,
  OWNED_MAX_ROWS,
  OWNED_MIN_COLS,
  OWNED_MIN_ROWS,
  RESIZE_STEP_COLS,
  TOUCH_ALT_ROWS_PER_STEP,
  TOUCH_GESTURE_PX,
  classifyTouchGesture,
  computeFitScale,
  computeMinScale,
  computeOwnedSize,
  fitFloor,
  flingVelocity,
  setOwnedWidth,
  shouldContinueFling,
  shouldStartFling,
  splitTouchScroll,
  touchWheelDelta,
} from "./terminal-geometry.js";
export type {
  FlingSample,
  TermSize,
  TouchGestureKind,
  TouchScrollSplit,
} from "./terminal-geometry.js";
export { bufferLinesToText, selectionToText } from "./term-copy.js";
export type { BufferLike, BufferLineLike } from "./term-copy.js";
export { createXtermHandle } from "./terminal-handle.js";
export type { TerminalFactory, TerminalHandle } from "./terminal-handle.js";

export interface FollowState {
  following: boolean;
}

// Used only when xterm has not been measured yet (no layout at all).
const FALLBACK_ROW_HEIGHT = 17;

export interface TerminalViewCallbacks {
  onUserInput: (text: string) => void;
  /** xterm's binary input (mouse reports): never typing, never a latch. */
  onBinaryInput?: (data: string) => void;
  onFollowChange?: (state: FollowState) => void;
}

export class TerminalView {
  private readonly factory: TerminalFactory;
  private readonly callbacks: TerminalViewCallbacks;
  private fit: HTMLElement | null = null;
  private scaler: HTMLElement | null = null;
  private host: HTMLElement | null = null;
  private pane: HTMLElement | null = null;
  private handle: TerminalHandle | null = null;
  private cols = 0;
  private rows = 0;
  private following = true;
  private alternate = false;
  /** Fractional history rows carried between touch steps. */
  private touchLineRemainder = 0;
  private readonly fling = new Fling();
  private readonly altScroll: AltScroll;
  private readonly pasteMode = new BracketedPasteTracker();
  private readonly appCursor = new AppCursorTracker();
  private stopObserving: (() => void) | null = null;
  private paneClick: { parent: HTMLElement; handler: () => void } | null = null;
  private touchGesture: {
    startX: number; startY: number; lastX: number; lastY: number;
    kind: TouchGestureKind; samples: FlingSample[];
    clientX: number; clientY: number;
  } | null = null;
  private flingFrame: number | null = null;
  private generation = 0;
  private readyPromise: Promise<void> = Promise.resolve();
  private resolveReady: (() => void) | null = null;
  private pendingWrites: Uint8Array[] = [];
  private selectionListeners = new Set<() => void>();
  // A guest's own text size in px; with one the view stops width-fitting.
  private fontSize: number | null = null;
  private fitNatural = false;
  private readonly guestSelect = new GuestSelect({
    host: () => this.host, handle: () => this.handle,
    grid: () => ({ cols: this.cols, rows: this.rows,
      rowHeight: Number(this.fit?.dataset.rowHeight), scale: this.currentScale() }),
  });

  constructor(factory: TerminalFactory, callbacks: TerminalViewCallbacks) {
    this.factory = factory;
    this.callbacks = callbacks;
    this.altScroll = new AltScroll(
      () => this.host?.querySelector(".xterm") ?? null,
      (pending) => this.callbacks.onFollowChange?.({ following: !pending }),
    );
  }

  // The scaffold: .term-pane (sizes and scrolls) > .term-fit (width
  // 100 %) > .term-scale (the visual box) > .term-host (xterm's natural
  // pixel size, shrunk by one transform:scale). The terminal opens only
  // once the real face is loaded, or the 1.5 s fallback fired.
  mount(parent: HTMLElement, cols: number, rows: number): void {
    this.dispose();
    const generation = this.generation;
    const fit = document.createElement("div");
    fit.className = "term-fit";
    const scaler = document.createElement("div");
    scaler.className = "term-scale";
    const host = document.createElement("div");
    host.className = "term-host";
    scaler.appendChild(host);
    fit.appendChild(scaler);
    parent.appendChild(fit);
    this.fit = fit;
    this.scaler = scaler;
    this.host = host;
    this.pane = parent;
    this.cols = cols;
    this.rows = rows;
    // Always owning: the fit height is layout-fixed (the filled pane on a
    // phone, 40dvh elsewhere), never following the scaled content, so a
    // refit never feeds back into the asserted size and resets itself.
    parent.dataset.sizeOwner = "true";
    // Tapping anywhere in the pane — the terminal or its padding — focuses
    // xterm's hidden textarea so the phone keyboard opens. The listener
    // lives on the shell-owned pane (host clicks bubble up to it), so
    // dispose removes it; the fit's own listeners go with the scaffold.
    const onPaneClick = (): void => {
      if (this.handle) {
        openPhoneKeyboard(this);
        return;
      }
      // Tapped while xterm is still behind the font gate: focus once it
      // opens, unless a remount or dispose replaced this attach first.
      void this.readyPromise.then(() => {
        if (this.generation === generation) {
          openPhoneKeyboard(this);
        }
      });
    };
    parent.addEventListener("click", onPaneClick);
    this.paneClick = { parent, handler: onPaneClick };
    // One-finger scroll (capture pre-empts xterm's own touch scroll; the move
    // listener is non-passive so vertical drags preventDefault, horizontal never do).
    fit.addEventListener("touchstart", (ev) => this.onTouchStart(ev), { passive: true, capture: true });
    fit.addEventListener("touchmove", (ev) => this.onTouchMove(ev), { passive: false, capture: true });
    fit.addEventListener("touchend", (ev) => this.onTouchEnd(ev), { passive: true });
    fit.addEventListener("touchcancel", () => this.onTouchCancel(), { passive: true });
    const refit = () => {
      this.refit();
      this.pinToBottom();
    };
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(refit);
      // Both boxes: the pane carries the panel resize (and the browser
      // zoom, which lands as layout), the fit carries the visual-height
      // settle. Neither write feeds back into the pane's own size, so the
      // observer fires at most once more per change — never a loop.
      observer.observe(parent);
      observer.observe(fit);
      this.stopObserving = () => observer.disconnect();
    } else {
      globalThis.addEventListener("resize", refit);
      this.stopObserving = () => globalThis.removeEventListener("resize", refit);
    }
    if (typeof globalThis.requestAnimationFrame === "function") {
      globalThis.requestAnimationFrame(refit);
    }
    if (typeof document !== "undefined" && "fonts" in document) {
      void document.fonts.ready.then(refit);
    }
    this.refreshFollow();
    const gate = terminalFontGate();
    if (gate) {
      this.readyPromise = new Promise<void>((resolve) => {
        this.resolveReady = resolve;
      });
      void gate.then(() => {
        if (this.host !== host || this.generation !== generation) {
          this.settleReady();
          return;
        }
        this.openTerminal();
      });
    } else {
      this.openTerminal();
      this.readyPromise = Promise.resolve();
    }
  }

  /** Resolves when xterm is open; writes made before that are buffered. */
  ready(): Promise<void> {
    return this.readyPromise;
  }

  get fitted(): boolean {
    return this.handle !== null;
  }

  get isFollowing(): boolean {
    return this.following;
  }

  /** True while xterm's alternate (fullscreen) buffer is active. */
  get isAlternate(): boolean {
    return this.alternate;
  }

  write(data: Uint8Array): void {
    this.pasteMode.track(data);
    this.appCursor.track(data);
    if (this.handle) {
      this.handle.write(data);
      return;
    }
    this.pendingWrites.push(data);
  }

  bracketedPasteOn(): boolean { return this.pasteMode.isOn(); }
  appCursorOn(): boolean { return this.appCursor.isOn(); }
  clear(): void {
    this.pendingWrites.length = 0;
    this.handle?.clear();
  }

  focus(): void {
    this.handle?.focus();
  }

  blur(): void {
    this.handle?.blur();
  }

  /** The current drag selection, or "" while closed or unselected. */
  getSelection(): string {
    return this.handle?.getSelection() ?? "";
  }

  /**
   * Fires when the drag selection changes. Subscribing before xterm opens
   * is fine: the view forwards to the handle once it exists.
   */
  onSelectionChange(callback: () => void): () => void {
    this.selectionListeners.add(callback);
    return () => {
      this.selectionListeners.delete(callback);
    };
  }

  /** The last maxLines logical lines of the active buffer, or "" while closed. */
  bufferText(maxLines: number): string {
    return this.handle?.bufferText(maxLines) ?? "";
  }

  // The cols × rows that fit this device's panel (terminal-grid-fit.ts).
  ownedSize(): TermSize | null {
    return ownedSizeOf(this.geometry());
  }

  // The rows that fill the panel once `cols` columns are fitted to its
  // width. Null until measured, and on the wide layout.
  rowsFor(cols: number): number | null {
    return rowsForFit(this.geometry(), cols);
  }

  private geometry(): GridGeometry {
    return {
      handle: this.handle,
      fit: this.fit,
      pane: this.pane,
      cols: this.cols,
      rows: this.rows,
      natural: this.naturalSize(),
    };
  }

  // Resizes the local terminal (the host's size changed, or this device
  // asserted its own) and refits. A terminal still behind the font gate
  // opens at the new size. False when the size is invalid or unchanged.
  resize(cols: number, rows: number): boolean {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0) {
      return false;
    }
    if (cols === this.cols && rows === this.rows) {
      this.refit();
      this.pinToBottom();
      return false;
    }
    this.cols = cols;
    this.rows = rows;
    this.handle?.resize?.(cols, rows);
    this.refit();
    // A resize reflows the buffer and the viewport can jump to the top;
    // while following, pin it back to the latest line at once instead of
    // showing the top first and scrolling down after.
    this.pinToBottom();
    return true;
  }

  /**
   * Scroll the tail into view while following the shell — after a resize,
   * reconnect, mount, buffer exit or keyboard layout change. A no-op
   * while the user reads history or a fullscreen app owns the frame.
   */
  pinToBottom(): void {
    if (this.following && !this.alternate) {
      this.handle?.scrollToBottom();
      if (this.pane) {
        this.pane.scrollTop = this.pane.scrollHeight;
      }
    }
  }

  /** The local terminal's current grid, 0 × 0 before mount. */
  get size(): TermSize {
    return { cols: this.cols, rows: this.rows };
  }

  /**
   * A guest's own text size in CSS px: the grid is never touched, and the
   * view stops fitting the width. Applies at once, or on open.
   */
  setFontSize(px: number): void {
    this.fontSize = px;
    this.fitNatural = true;
    this.handle?.setFontSize?.(px);
    this.refit();
    // The renderer may apply the face a frame later: measure again then.
    if (typeof globalThis.requestAnimationFrame === "function") {
      globalThis.requestAnimationFrame(() => this.refit());
    }
  }

  /**
   * The guest's drag selection for fine pointers: the drag selects text and
   * the program gets no moves; clicks, the wheel and Ctrl+C without a
   * selection still reach it. See terminal-guest-select.ts.
   */
  setGuestSelect(on = true): void {
    this.guestSelect.set(on);
  }

  /** Steps up still pending in the alternate buffer (the latest button's count). */
  get pendingUpSteps(): number {
    return this.altScroll.pendingUp;
  }

  scrollToLatest(): void {
    // Fullscreen has no tail to follow: latest sends the pending steps back
    // down, and follow stays off until the app exits back to the shell.
    if (this.alternate) {
      this.altScroll.latest();
      this.setFollowing(false);
      return;
    }
    this.setFollowing(true);
    this.pinToBottom();
  }

  refit(): void {
    // Mid-swipe, or with the Session pane hidden, the size holds: the
    // settled layout refits once (SWIPE_SETTLED), never the drag's box.
    if (swipeHoldsSize(this.pane)) {
      return;
    }
    const fit = this.fit;
    const scaler = this.scaler;
    const host = this.host;
    const natural = this.naturalSize();
    if (!fit || !scaler || !host || !natural) {
      return;
    }
    const naturalWidth = natural.width;
    const naturalHeight = natural.height;
    // Both renderers size .xterm-screen in layout px (a CSS transform does
    // not affect offsetHeight), so this is the unscaled row height.
    const rowHeight = this.rows > 0 ? naturalHeight / this.rows : FALLBACK_ROW_HEIGHT;
    // The normal buffer fits the width; the alternate (fullscreen) buffer
    // fits the whole frame into the fit box (its height is the visible
    // height, capped at 60vh by the stylesheet). Before any layout the
    // box has no height yet, so alternate falls back to the width fit. A
    // guest with its own size fits nothing: the scale stays 1 so the size
    // is really the size, and a wide grid pans inside the pane.
    const fitAll = this.alternate && fit.clientHeight > 0;
    // Every grid width-fits the panel: the fitted scale, never below it.
    const scale = this.fitNatural
      ? 1
      : computeFitScale(fit.clientWidth, fit.clientHeight, naturalWidth, naturalHeight, fitAll);
    // One scale, applied once: the host is natural-size and carries the
    // transform; the scaler is the visual box (natural × scale) that
    // clips it, so the terminal never renders at scale².
    // xterm hangs its scrollbar from its wrapper, which fills the host: at the
    // panel's width instead of the grid's, the bar would float over the text.
    host.style.width = `${naturalWidth}px`;
    host.style.transform = `scale(${scale})`;
    scaler.style.width = `${naturalWidth * scale}px`;
    scaler.style.height = `${naturalHeight * scale}px`;
    fit.dataset.scale = `${scale}`;
    fit.dataset.buffer = this.alternate ? "alternate" : "normal";
    fit.dataset.rowHeight = `${rowHeight}`;
    this.pane?.style.setProperty("--term-visual-h", `${naturalHeight * scale}px`);
    // The latest button sits beside the pane in the stage: it lifts above the
    // last row (where the person types) by one row's scaled height.
    this.pane?.parentElement?.style.setProperty("--term-row-px", `${rowHeight * scale}px`);
    // A stale horizontal scroll would clip the line start after the scale
    // shrinks (open, resize): anchor the pane at the left edge so
    // the line start is always visible. Panning right stays the user's own
    // move — scrolls never refit, so this never yanks a manual pan back.
    if (this.pane) {
      this.pane.scrollLeft = 0;
    }
  }

  // The terminal's unscaled pixel size. The scale measures the real
  // .xterm-screen, never the .xterm wrapper: the wrapper can be narrower
  // than the screen it holds, and a scale from the wrapper overflows the
  // panel on the right.
  private naturalSize(): { width: number; height: number } | null {
    const host = this.host;
    if (!host) {
      return null;
    }
    const content = host.firstElementChild ?? host;
    const screen = host.querySelector<HTMLElement>(".xterm-screen");
    const width = screen && screen.scrollWidth > 0 ? screen.scrollWidth : content.scrollWidth;
    const height = screen && screen.offsetHeight > 0 ? screen.offsetHeight : content.scrollHeight;
    if (width <= 0 || height <= 0) {
      return null;
    }
    return { width, height };
  }

  dispose(): void {
    this.generation += 1;
    this.guestSelect.dispose();
    this.fontSize = null;
    this.fitNatural = false;
    this.settleReady();
    this.stopFling();
    this.altScroll.reset();
    this.stopObserving?.();
    this.stopObserving = null;
    if (this.paneClick) {
      this.paneClick.parent.removeEventListener("click", this.paneClick.handler);
      this.paneClick = null;
    }
    if (this.pane) {
      delete this.pane.dataset.sizeOwner;
    }
    this.handle?.dispose();
    this.handle = null;
    this.fit?.remove();
    this.fit = null;
    this.scaler = null;
    this.host = null;
    this.pane = null;
    this.cols = 0;
    this.rows = 0;
    this.touchGesture = null;
    this.following = true;
    this.alternate = false;
    this.pendingWrites.length = 0;
    this.selectionListeners.clear();
  }

  private openTerminal(): void {
    const host = this.host;
    if (!host) {
      this.settleReady();
      return;
    }
    // The grid as it stands now: a resize behind the font gate counts.
    const handle = this.factory(host, this.cols, this.rows);
    this.handle = handle;
    if (this.fontSize !== null) {
      handle.setFontSize?.(this.fontSize);
    }
    this.guestSelect.bind();
    handle.onUserInput((text) => {
      this.altScroll.handleInput(text);
      this.callbacks.onUserInput(text);
    });
    // Binary reports are never typing, so they skip the touch-scroll count
    // exactly like wheel reports and go straight to the session.
    handle.onBinaryInput?.((data) => {
      this.callbacks.onBinaryInput?.(data);
    });
    handle.onScroll(() => this.refreshFollow());
    handle.onSelectionChange(() => this.emitSelectionChange());
    // Wheel and touch scrolling never fire onScroll (xterm suppresses it on
    // the viewport path), so follow-bottom watches the viewport itself.
    host.querySelector(".xterm-viewport")?.addEventListener("scroll", () => this.refreshFollow());
    handle.onBufferChange?.(() => this.syncBufferMode());
    handle.onReady(() => this.settleReady());
    for (const data of this.pendingWrites.splice(0)) {
      handle.write(data);
    }
    this.refit();
    // A (re)opened terminal reflows onto its grid: pin the tail at once so
    // a reconnect lands on the last row instead of the scrolled top.
    this.pinToBottom();
  }

  private settleReady(): void {
    const resolve = this.resolveReady;
    this.resolveReady = null;
    resolve?.();
  }

  private refreshFollow(): void {
    // Follow-bottom is off while the alternate buffer is active: a
    // fullscreen frame has no tail to follow, only a whole screen to show.
    if (this.alternate) {
      this.setFollowing(false);
      return;
    }
    const atBottom = this.handle?.isAtBottom() ?? true;
    this.setFollowing(atBottom);
  }

  // A fullscreen app entered or left: entering drops any bottom scroll so
  // the frame paints from the top, switches follow off and refits to the
  // whole frame; leaving resumes the width fit plus follow-bottom.
  private syncBufferMode(): void {
    const alternate = this.handle?.isAlternateBuffer?.() ?? false;
    if (alternate === this.alternate) {
      return;
    }
    this.alternate = alternate;
    if (alternate) {
      this.setFollowing(false);
    } else {
      this.altScroll.clear();
      this.refreshFollow();
    }
    this.refit();
    // Leaving the fullscreen frame returns to the shell tail: pin it, so
    // the last row is visible instead of wherever the frame left it.
    // Entering is a no-op (a fullscreen frame has no tail to follow).
    this.pinToBottom();
    if (alternate && this.pane) {
      this.pane.scrollTop = 0;
    }
  }

  private setFollowing(following: boolean): void {
    if (this.following === following) {
      return;
    }
    this.following = following;
    this.callbacks.onFollowChange?.({ following });
  }

  private emitSelectionChange(): void {
    for (const listener of [...this.selectionListeners]) {
      listener();
    }
  }

  private onTouchStart(ev: TouchEvent): void {
    this.stopFling();
    if (ev.touches.length === 2) {
      // A second finger ends one-finger tracking; the event still reaches
      // xterm untouched.
      this.touchGesture = null;
      return;
    }
    if (ev.touches.length !== 1) {
      this.touchGesture = null;
      return;
    }
    const touch = ev.touches[0];
    if (!touch) {
      return;
    }
    this.beginGesture(touch, ev.timeStamp);
    // One finger stays with the view, never with xterm's touch scroll as well.
    ev.stopPropagation();
  }

  private onTouchMove(ev: TouchEvent): void {
    if (ev.touches.length === 2) {
      // Two fingers belong to xterm untouched.
      return;
    }
    const gesture = this.touchGesture;
    const touch = ev.touches[0];
    if (!gesture || !touch || ev.touches.length !== 1) {
      return;
    }
    ev.stopPropagation();
    gesture.clientX = touch.clientX;
    gesture.clientY = touch.clientY;
    if (gesture.kind === "undecided") {
      gesture.kind = classifyTouchGesture(touch.clientX - gesture.startX, touch.clientY - gesture.startY);
      if (gesture.kind === "undecided") {
        gesture.lastX = touch.clientX;
        gesture.lastY = touch.clientY;
        return;
      }
      // The classifying move carries the whole gesture so far: nothing under 8 px is dropped.
      gesture.lastX = gesture.startX;
      gesture.lastY = gesture.startY;
    }
    if (gesture.kind === "horizontal") {
      // Left to the browser: a wide pane pans sideways natively.
      gesture.lastX = touch.clientX;
      gesture.lastY = touch.clientY;
      return;
    }
    ev.preventDefault();
    gesture.samples.push({ y: touch.clientY, t: ev.timeStamp });
    const fingerDy = touch.clientY - gesture.lastY;
    gesture.lastX = touch.clientX;
    gesture.lastY = touch.clientY;
    this.applyTouchScroll(fingerDy, touch.clientX, touch.clientY);
  }

  private onTouchEnd(ev: TouchEvent): void {
    const gesture = this.touchGesture;
    if (ev.touches.length === 1) {
      // A lifted finger leaves one behind: it starts a fresh gesture from
      // where it is, never a jump from the old anchor.
      const touch = ev.touches[0];
      this.touchGesture = null;
      if (touch) {
        this.beginGesture(touch, ev.timeStamp);
      }
      return;
    }
    this.touchGesture = null;
    if (ev.touches.length !== 0 || !gesture || gesture.kind !== "vertical") {
      this.fling.clear();
      return;
    }
    // A tap and a horizontal drag never fling; a fast vertical tail does.
    const lifted = ev.changedTouches[0];
    const samples = lifted ? [...gesture.samples, { y: lifted.clientY, t: ev.timeStamp }] : gesture.samples;
    const velocity = flingVelocity(samples);
    if (shouldStartFling(velocity)) {
      this.startFling(velocity, gesture.clientX, gesture.clientY, ev.timeStamp);
    } else {
      this.fling.clear();
    }
  }

  private onTouchCancel(): void {
    this.touchGesture = null;
    this.fling.clear();
  }

  private beginGesture(touch: Touch, timeStamp: number): void {
    this.touchGesture = {
      startX: touch.clientX, startY: touch.clientY,
      lastX: touch.clientX, lastY: touch.clientY,
      kind: "undecided",
      samples: [{ y: touch.clientY, t: timeStamp }],
      clientX: touch.clientX, clientY: touch.clientY,
    };
  }

  // One vertical step in finger space (positive when the finger moved down):
  // the pane absorbs what it can, the rest reaches xterm: history rows in the
  // normal buffer, a synthetic wheel on .xterm in the alternate buffer.
  private applyTouchScroll(fingerDy: number, clientX: number, clientY: number): void {
    const scrollDelta = -fingerDy;
    if (scrollDelta === 0) {
      return;
    }
    let terminalPx = scrollDelta;
    const pane = this.pane;
    if (pane) {
      const split = splitTouchScroll(scrollDelta, pane.scrollTop, pane.scrollHeight, pane.clientHeight);
      if (split.pane !== 0) {
        pane.scrollTop += split.pane;
      }
      terminalPx = split.terminal;
    }
    if (terminalPx === 0) {
      return;
    }
    // The normal buffer's history moves by xterm's own scrollLines: a
    // synthetic wheel no longer reaches xterm 6's smooth scroller. The
    // alternate buffer keeps the wheel on .xterm (xterm turns it into keys).
    if (!this.alternate && this.handle?.scrollLines) {
      this.scrollHistoryBy(terminalPx);
      return;
    }
    this.altScroll.scrollBy(terminalPx, this.touchRowPx(), clientX, clientY);
  }

  // Finger-space px to whole rows: the remainder carries over so slow drags
  // still move the history. Negative px (finger down) scrolls up.
  private scrollHistoryBy(px: number): void {
    const rowPx = this.touchRowPx();
    if (!(rowPx > 0)) {
      return;
    }
    this.touchLineRemainder += px / rowPx;
    const lines = Math.trunc(this.touchLineRemainder);
    if (lines === 0) {
      return;
    }
    this.touchLineRemainder -= lines;
    this.handle?.scrollLines?.(lines);
  }

  // One row on screen: the unscaled row height times the fitted scale.
  private touchRowPx(): number {
    const rowHeight = Number(this.fit?.dataset.rowHeight);
    return rowHeight > 0 ? rowHeight * this.currentScale() : 0;
  }

  private currentScale(): number {
    const scale = Number(this.fit?.dataset.scale);
    return scale > 0 ? scale : 1;
  }

  // The momentum after a lifted flick: the fling model integrates its decay
  // over the frame times, and each frame's distance moves the view.
  private startFling(velocity: number, clientX: number, clientY: number, now: number): void {
    this.stopFling();
    if (typeof globalThis.requestAnimationFrame !== "function") {
      return;
    }
    this.fling.start(velocity, now);
    const step = (time: number): void => {
      const distance = this.fling.tick(time);
      if (distance !== 0) {
        this.applyTouchScroll(distance, clientX, clientY);
      }
      this.flingFrame = this.fling.active ? globalThis.requestAnimationFrame(step) : null;
    };
    this.flingFrame = globalThis.requestAnimationFrame(step);
  }

  // A touch stops the momentum at once; its speed stays for a carry.
  private stopFling(): void {
    this.fling.halt();
    if (this.flingFrame !== null) {
      globalThis.cancelAnimationFrame(this.flingFrame);
      this.flingFrame = null;
    }
  }
}
