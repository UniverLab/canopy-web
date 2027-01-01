// SPDX-License-Identifier: Apache-2.0
// The production terminal handle: xterm.js opened once with the
// snapshot's grid, behind the TerminalHandle the views drive. Split out
// of terminal.ts to keep the view a readable size.

import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { bufferLinesToText, handleCopyKeydown } from "./term-copy.js";
import { handleNewlineKeydown } from "./term-newline.js";
import {
  TERMINAL_DPR_1_LIMIT,
  TERMINAL_FONT_FAMILY,
  terminalFontSizeForDpr,
} from "./terminal-font.js";
import { isDesktopLayout, readDesktopFontSize } from "./terminal-prefs.js";
import { THEME } from "./terminal-theme.js";

export interface TerminalHandle {
  write: (data: Uint8Array) => void;
  clear: () => void;
  focus: () => void;
  blur: () => void;
  scrollToBottom: () => void;
  /** Scroll the normal buffer by amount rows (negative is up). Absent means no scrollback control. */
  scrollLines?: (amount: number) => void;
  isAtBottom: () => boolean;
  /** True while xterm's alternate (fullscreen) buffer is active. Absent means always normal. */
  isAlternateBuffer?: () => boolean;
  /** Fires when the active buffer changes between normal and alternate. */
  onBufferChange?: (callback: () => void) => () => void;
  onUserInput: (callback: (text: string) => void) => () => void;
  onScroll: (callback: () => void) => () => void;
  /** Fires once the terminal is open (and the WebGL attempt settled). */
  onReady: (callback: () => void) => () => void;
  /** Mouse reports: xterm emits them as binary strings, never through onData. Absent means no binary input. */
  onBinaryInput?: (callback: (data: string) => void) => () => void;
  /** The current drag selection, or "" when there is none. */
  getSelection: () => string;
  /** Select length cells from (column, row); absent means no selection control. */
  select?: (column: number, row: number, length: number) => void;
  /** Select whole buffer rows; absent means no selection control. */
  selectLines?: (start: number, end: number) => void;
  /**
   * The buffer row of the viewport's top row (xterm's ydisp): a viewport
   * row plus this is the buffer row a select call wants. Absent means 0.
   */
  selectionBaseRow?: () => number;
  /** Fires when the drag selection changes. */
  onSelectionChange: (callback: () => void) => () => void;
  /** The last maxLines logical lines of the active buffer as plain text. */
  bufferText: (maxLines: number) => string;
  /** Resize the local terminal to cols × rows. Absent means a fixed size. */
  resize?: (cols: number, rows: number) => void;
  /**
   * The terminal's own text size in CSS px. The grid is untouched — only
   * the glyphs change, and the view refits around them. Absent means the
   * size is fixed at open.
   */
  setFontSize?: (px: number) => void;
  dispose: () => void;
}

export type TerminalFactory = (host: HTMLElement, cols: number, rows: number) => TerminalHandle;

/** The computer chunk's key gate once it lands; null on a phone or before it. */
let pageTakesTerminalKey: ((ev: KeyboardEvent) => boolean) | null = null;
let keyGateWarming = false;

/**
 * Fetch the computer chunk's key gate on the computer layout only, so the
 * phone never requests it. The first terminal keypress may land before the
 * chunk resolves; then the bytes go through, as on the phone.
 */
function warmKeyGate(): void {
  if (keyGateWarming || !isDesktopLayout()) {
    return;
  }
  keyGateWarming = true;
  void import("./desktop-key-gate.js").then(
    (gate) => {
      pageTakesTerminalKey = (ev) => gate.terminalKeyTakenByPage(ev);
    },
    () => {
      // The chunk failed: every key reaches the program.
    },
  );
}

let keyGateArmed = false;

/** A widen into the computer layout fetches the gate for an open terminal. */
function armKeyGateOnWiden(): void {
  if (keyGateArmed) {
    return;
  }
  keyGateArmed = true;
  try {
    if (typeof globalThis.matchMedia !== "function") {
      return;
    }
    const query = globalThis.matchMedia("(min-width: 1024px) and (pointer: fine)");
    query.addEventListener?.("change", () => warmKeyGate());
  } catch {
    // No layout listener: the open-time warm above still applies.
  }
}

/** Who may warm the computer chunk's key gate. The guest keeps the phone
 * layout on every window, so its terminals never fetch the gate. */
export interface XtermHandleOptions {
  keyGate?: boolean;
}

export function createXtermHandle(
  host: HTMLElement,
  cols: number,
  rows: number,
  opts?: XtermHandleOptions,
): TerminalHandle {
  // The computer layout draws at its final size (no transform), so the
  // face opens at its CSS size: 16 px at DPR 1, 14 px elsewhere
  // (see terminal-font.ts). The size is fixed at open — a later browser
  // zoom lands as layout and the column fit absorbs it, no re-open.
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : undefined;
  const fontSize = (isDesktopLayout() ? readDesktopFontSize() : null) ?? terminalFontSizeForDpr(dpr);
  const terminal = new Terminal({
    cols,
    rows,
    scrollback: 2000,
    fontSize,
    fontFamily: TERMINAL_FONT_FAMILY,
    fontWeight: 400,
    fontWeightBold: 700,
    // Box drawing and block elements are drawn by the renderer, so a
    // canopy TUI's frames never depend on a font's glyph metrics.
    customGlyphs: true,
    // Opaque: at DPR 1 on the computer layout the DOM renderer stays and
    // the operating system smooths its glyphs against this background.
    allowTransparency: false,
    theme: { ...THEME },
  });
  terminal.open(host);
  // The gate rides the computer chunk; the phone and the guest never
  // fetch it. A widen arms the listener for an open terminal.
  if (opts?.keyGate !== false) {
    warmKeyGate();
    armKeyGateOnWiden();
  }
  // The WebGL renderer loads after the first frame: the terminal is already
  // on screen and working on the DOM renderer while its chunk is fetched.
  // A failed load or a context loss leaves xterm's DOM renderer running.
  // On the computer layout at DPR 1 the DOM renderer stays: it gets the
  // operating system's text smoothing and an exact mouse map, while the
  // opaque background keeps box drawing continuous.
  const dprAtMostOne = !(dpr != null && dpr > TERMINAL_DPR_1_LIMIT);
  const domStays = dprAtMostOne && isDesktopLayout();
  let disposed = false;
  if (domStays) {
    // No WebGL attach: the DOM renderer is the renderer.
  } else {
    requestAnimationFrame(() => {
      void import("./terminal-webgl.js")
        .then(({ attachWebgl }) => {
          if (!disposed) {
            attachWebgl(terminal);
          }
        })
        .catch(() => {
          // The chunk did not load: xterm keeps the DOM renderer.
        });
    });
  }
  // Ctrl+Shift+C with a selection copies instead of reaching the session;
  // Shift+Enter starts a new line; the computer layout's own shortcuts
  // (F1, Ctrl+B and the rest) are the page's and never reach the program;
  // every other key (plain Ctrl+C included) still goes through.
  terminal.attachCustomKeyEventHandler(
    (ev) =>
      handleCopyKeydown(ev, () => terminal.getSelection()) &&
      handleNewlineKeydown(ev, (data) => terminal.input(data)) &&
      !(pageTakesTerminalKey?.(ev) ?? false),
  );
  // Test hook: the fake host's e2e reads the active buffer through it —
  // buffer reads work under WebGL too, where the DOM carries no row text.
  (host as unknown as { __xterm?: Terminal }).__xterm = terminal;
  return {
    write: (data) => terminal.write(data),
    clear: () => terminal.reset(),
    focus: () => terminal.focus(),
    blur: () => terminal.blur(),
    scrollToBottom: () => terminal.scrollToBottom(),
    scrollLines: (amount) => terminal.scrollLines(amount),
    isAtBottom: () => {
      const buffer = terminal.buffer.active;
      return buffer.viewportY >= buffer.baseY;
    },
    isAlternateBuffer: () => terminal.buffer.active.type === "alternate",
    onBufferChange: (callback) => {
      const sub = terminal.buffer.onBufferChange(() => callback());
      return () => sub.dispose();
    },
    onUserInput: (callback) => {
      const sub = terminal.onData(callback);
      return () => sub.dispose();
    },
    onBinaryInput: (callback) => {
      const sub = terminal.onBinary(callback);
      return () => sub.dispose();
    },
    onScroll: (callback) => {
      const sub = terminal.onScroll(() => callback());
      return () => sub.dispose();
    },
    onReady: (callback) => {
      callback();
      return () => {};
    },
    getSelection: () => terminal.getSelection(),
    select: (column, row, length) => terminal.select(column, row, length),
    selectLines: (start, end) => terminal.selectLines(start, end),
    selectionBaseRow: () => terminal.buffer.active.viewportY,
    onSelectionChange: (callback) => {
      const sub = terminal.onSelectionChange(() => callback());
      return () => sub.dispose();
    },
    bufferText: (maxLines) => bufferLinesToText(terminal.buffer.active, maxLines),
    resize: (nextCols, nextRows) => terminal.resize(nextCols, nextRows),
    setFontSize: (px) => {
      terminal.options.fontSize = px;
    },
    dispose: () => {
      disposed = true;
      terminal.dispose();
    },
  };
}
