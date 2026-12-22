// SPDX-License-Identifier: Apache-2.0
// The session view's terminal controls: the resize buttons, the key-bar
// switch, the Prompt Builder button, the fullscreen button, the latest
// button, and the per-session width slider. Rendered as HTML beside the
// terminal pane (the latest button floats over the pane's bottom-right
// corner) and wired to the open TerminalView plus the shell's live
// session state.
//
// This device always owns the size: it computes the cols × rows that fit
// its own panel (TerminalView.ownedSize), resizes the local terminal to
// them and asserts them to the host, then re-asserts (debounced) whenever
// the panel changes — a resize, an orientation change, fullscreen. The
// slider and the resize buttons reach assertSize directly: the buttons
// step the remembered width by RESIZE_STEP_COLS columns and assert at
// once, rows always staying fitted to the panel.
// The host's `resized` frame lands in handleResized: an echo of this
// device's own size is ignored, anything else is followed in place with
// no answer back (no resize ping-pong) — the next tap, key, button press
// or slider move re-asserts this device's size again.

import { icon } from "./icons-dom.js";
import {
  OWNED_MAX_COLS,
  OWNED_MIN_COLS,
  RESIZE_STEP_COLS,
  setOwnedWidth,
} from "./terminal-geometry.js";
import type { TermSize, TerminalView } from "./terminal.js";
import {
  CONTROL_WIDTH_STEP,
  PHONE_DEFAULT_COLS,
  pointerIsFine,
  readControlWidth,
  readKeyBarVisible,
  writeControlWidth,
  writeKeyBarVisible,
} from "./terminal-prefs.js";

// The fullscreen control only exists where the browser can honour it:
// iPhone Safari reports fullscreenEnabled false, and an installed
// standalone app is already chromeless.
function fullscreenAvailable(): boolean {
  try {
    if (typeof document === "undefined" || document.fullscreenEnabled !== true) {
      return false;
    }
    return (
      typeof globalThis.matchMedia !== "function" ||
      !globalThis.matchMedia("(display-mode: standalone)").matches
    );
  } catch {
    return false;
  }
}

export function termControlsHtml(): string {
  const fullscreen = fullscreenAvailable()
    ? `
        <button type="button" id="term-fullscreen" aria-pressed="false" aria-label="Enter fullscreen">${icon("maximize")}</button>`
    : "";
  return `
      <div class="term-controls">
        <button type="button" id="term-zoom-out" aria-label="Show fewer columns">${icon("minus")}</button>
        <button type="button" id="term-zoom-in" aria-label="Show more columns">${icon("plus")}</button>
        <button
          type="button"
          id="term-keys"
          aria-pressed="${readKeyBarVisible() ? "true" : "false"}"
          aria-label="Show terminal keys"
          title="Show or hide the terminal keys"
        >${icon("keyboard")}<span>Keys</span></button>
        <button type="button" id="term-quickinput" aria-pressed="false" aria-label="Show quick input" title="Show or hide the quick input">${icon("cornerDownLeft")}<span>Quick</span></button>
        <button type="button" id="term-builder" aria-label="Builder">${icon("blocks")}<span>Builder</span></button>
        <button type="button" id="term-copy" aria-label="Copy text" title="Copy text from the terminal">${icon("copy")}</button>${fullscreen}
      </div>`;
}

/**
 * The latest button, floating over the terminal card's bottom-right
 * corner rather than in the toolbar row, where an eighth 44 px target
 * wrapped onto a row of its own on a phone and cost the terminal a row.
 * Icon-only at every width: the aria-label and the title name it. The
 * shell renders it inside the `.term-stage` beside `#term-pane`.
 */
export function termLatestHtml(): string {
  return `
        <button
          type="button"
          id="term-latest"
          hidden
          aria-label="Scroll to the latest output"
          title="Scroll to the latest output"
        >${icon("arrowDown")}</button>`;
}

/**
 * Whether the latest button stays hidden. On the shell's buffer it shows
 * while the view no longer follows the bottom. A fullscreen app has no
 * tail to follow (follow stays off) and the button floats over the frame,
 * often over the app's own input line, so there it shows only while the
 * pane is scrolled away from the frame's top, which a tap brings back.
 */
export function latestHidden(following: boolean, alternate: boolean, paneScrollTop: number): boolean {
  return alternate ? paneScrollTop <= 0 : following;
}

/**
 * The phone layout: the page's narrow-or-touch arrangement. A coarse-pointer
 * laptop matches the second arm even at a wide viewport, so this is an OR
 * where the stylesheet's 639 px rule is width-only.
 */
export function isPhoneLayout(): boolean {
  try {
    if (
      typeof globalThis.matchMedia === "function" &&
      globalThis.matchMedia("(max-width: 639px)").matches
    ) {
      return true;
    }
  } catch {
    // Fall through to the pointer check.
  }
  return !pointerIsFine();
}

// The size row lives below the keybar, not beside the controls: the ten
// keys must all stay inside a 360×640 viewport, and any row above them
// pushes the second key row out of view. The whole label is the slider's
// 44 px target and the output names the cols × rows in effect.
/** The slider's maximum: the phone bound, or the fitted cols on a wide screen. */
export function sliderMaxCols(fittedCols: number | null): number {
  if (!isPhoneLayout() && fittedCols !== null) {
    return Math.max(OWNED_MAX_COLS, fittedCols);
  }
  return OWNED_MAX_COLS;
}

/**
 * The width the slider shows and sends: the remembered cols inside the
 * slider's range; else the phone default, or on a wide screen the cols
 * that fit the panel. Null fitted (no terminal yet) starts at the phone
 * default; the first assert syncs the thumb to the truth.
 */
export function sliderCols(sessionId: string | null, fittedCols: number | null): number {
  const max = sliderMaxCols(fittedCols);
  if (sessionId !== null) {
    const stored = readControlWidth(sessionId, max);
    if (stored !== null) {
      return stored;
    }
  }
  if (!isPhoneLayout() && fittedCols !== null) {
    return Math.max(OWNED_MIN_COLS, fittedCols);
  }
  return PHONE_DEFAULT_COLS;
}

export function termSizeHtml(sessionId: string | null, fittedCols: number | null): string {
  const max = sliderMaxCols(fittedCols);
  return `
      <div class="term-size">
        ${sizeScaleHtml(sliderCols(sessionId, fittedCols), max)}
      </div>`;
}

// The slider that names the width in columns: OWNED_MIN_COLS at its
// narrowest, the slider maximum at its widest (OWNED_MAX_COLS on a phone,
// the fitted cols on a wide screen), named as text at the slider's ends;
// rows always stay fitted to the panel.
function sizeScaleHtml(value: number, max: number): string {
  return `<label class="term-size-scale"><span>Size</span><span aria-hidden="true">${OWNED_MIN_COLS}</span><input type="range" id="term-size-scale" min="${OWNED_MIN_COLS}" max="${max}" step="${CONTROL_WIDTH_STEP}" value="${value}" aria-label="Terminal size"><span aria-hidden="true">${max}</span><output id="term-size-value"></output></label>`;
}

/** The slice of the open TerminalView the controls drive. */
export type TermControlsView = Pick<
  TerminalView,
  "scrollToLatest" | "isAlternate" | "fitted" | "ready" | "ownedSize" | "rowsFor"
>;

export interface TermControlsDeps {
  root: HTMLElement;
  sessionId: () => string | null;
  terminalView: () => TermControlsView | null;
  /** Send resize{id,cols,rows}: this device asserts its size to the host. */
  onControlSize: (cols: number, rows: number) => void;
  /** Send resize_release{id}: leaving the session, give the size back. */
  onReleaseSize: () => void;
  /** Resize the local terminal to cols × rows (the shell tracks the size). */
  onLocalSize: (cols: number, rows: number) => void;
  /** Open the Prompt Builder sheet; the controls row owns its button. */
  onBuilder: () => void;
  /** Open the Copy sheet; the controls row owns its button. */
  onCopy: () => void;
}

export interface TermControls {
  /** The latest button, for the shell to reveal as follow changes. */
  latestButton: HTMLButtonElement | null;
  /**
   * A terminal (re)mounted: assert the size that fits this panel again,
   * even when it did not change, so a reconnected or resized session keeps
   * the size this device asked for.
   */
  reassert: () => void;
  /** The panel layout changed: re-assert, debounced. */
  schedule: () => void;
  /**
   * A tap, a key or a slider move: re-assert this device's size at once
   * (a no-op when nothing changed). After a foreign size this is the tap
   * that takes the size back.
   */
  assertNow: () => void;
  /**
   * The host reports the session's PTY size. An echo of this device's own
   * is ignored; anything else resizes the local terminal at the fitted
   * scale with no answer back, and the next assertNow takes it back.
   */
  handleResized: (cols: number, rows: number) => void;
  /**
   * Stop watching the panel; the session view is going away. A device that
   * asserted a size releases it, so the host is not left on this panel's
   * grid; anything else sends nothing.
   */
  dispose: () => void;
}

/** Panel changes settle this long before the size is asserted again. */
export const SIZE_DEBOUNCE_MS = 150;
// A measurement that is not ready yet (the terminal still opening) retries
// on the debounce this many times before waiting for the next change.
const SIZE_MEASURE_RETRIES = 5;
// The sizes this device sent that the host may still echo back: a slow
// echo of an older one must not read as another device taking over.
const MAX_ASSERTED = 8;

function sameSize(a: TermSize | null, b: TermSize): boolean {
  return a !== null && a.cols === b.cols && a.rows === b.rows;
}

export function wireTermControls(deps: TermControlsDeps): TermControls {
  const { root } = deps;
  // The same +/− buttons, now resize controls: they step the remembered
  // width and assert it at once. The ids stay, so guests (who never render
  // this row) and old selectors keep working.
  root.querySelector("#term-zoom-in")?.addEventListener("click", () => stepWidth(RESIZE_STEP_COLS));
  root.querySelector("#term-zoom-out")?.addEventListener("click", () => stepWidth(-RESIZE_STEP_COLS));
  root.querySelector("#term-builder")?.addEventListener("click", () => deps.onBuilder());
  root.querySelector("#term-copy")?.addEventListener("click", () => deps.onCopy());
  // The Keys switch hides the ten-key bar and nothing else: the resize
  // buttons and the builder stay put. The choice is remembered per device.
  const keysButton = root.querySelector<HTMLButtonElement>("#term-keys");
  const keyBar = root.querySelector<HTMLElement>("#keybar");
  const showKeyBar = (visible: boolean): void => {
    keysButton?.setAttribute("aria-pressed", visible ? "true" : "false");
    if (keyBar) {
      keyBar.hidden = !visible;
    }
  };
  if (keysButton) {
    showKeyBar(readKeyBarVisible());
    keysButton.addEventListener("click", () => {
      const next = keysButton.getAttribute("aria-pressed") !== "true";
      writeKeyBarVisible(next);
      showKeyBar(next);
    });
  }
  // Fullscreen is a tap, not a latch the shell tracks: the browser owns
  // the state, and fullscreenchange repaints the button (maximize when
  // windowed, minimize while fullscreen). The document listener drops
  // itself once a re-render orphans the button.
  const fsButton = root.querySelector<HTMLButtonElement>("#term-fullscreen");
  if (fsButton) {
    const paintFullscreen = (): void => {
      if (!fsButton.isConnected) {
        document.removeEventListener("fullscreenchange", paintFullscreen);
        return;
      }
      const active = document.fullscreenElement !== null;
      fsButton.setAttribute("aria-pressed", active ? "true" : "false");
      fsButton.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
      fsButton.innerHTML = icon(active ? "minimize" : "maximize");
    };
    fsButton.addEventListener("click", () => {
      if (document.fullscreenElement === null) {
        void document.documentElement
          .requestFullscreen({ navigationUI: "hide" })
          .catch(() => undefined);
      } else {
        void document.exitFullscreen().catch(() => undefined);
      }
    });
    document.addEventListener("fullscreenchange", paintFullscreen);
    paintFullscreen();
  }
  const latestButton = root.querySelector<HTMLButtonElement>("#term-latest");
  latestButton?.addEventListener("click", () => {
    deps.terminalView()?.scrollToLatest();
    // The tap means "follow now", or in fullscreen "back to the frame's
    // top": either way there is nothing left to jump to.
    if (latestButton) {
      latestButton.hidden = true;
    }
  });
  // Always owning: the device asserts the size that fits its own panel,
  // at once and (debounced) whenever the panel changes.
  let lastSent: TermSize | null = null;
  let asserted: TermSize[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retries = 0;
  let generation = 0;
  let unwatch: (() => void) | null = null;
  // A foreign size arrived since the last assert: the next assertNow (or
  // scheduled assert) forces the send even when the size compares equal.
  let needsReassert = false;
  // The host shows a size this device never asked for. Only the user takes
  // it back (tap, key, slider), never a layout settling by itself.
  let foreignSize = false;
  // Asserted at least once without a release since: dispose releases then.
  let active = false;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (): void => {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      assertSize(false);
    }, SIZE_DEBOUNCE_MS);
  };

  const paintScaleValue = (size: TermSize): void => {
    const value = root.querySelector<HTMLOutputElement>("#term-size-value");
    if (value !== null) {
      value.textContent = `${size.cols} × ${size.rows}`;
    }
  };

  // Dragging the slider remembers the cols and lets the panel's own
  // debounce re-send the width: no second timer. Typed or dragged values
  // clamp to the slider's own range and the thumb writes back, so the
  // slider never names a width outside it.
  const bindScale = (input: HTMLInputElement): void => {
    input.addEventListener("input", () => {
      const id = deps.sessionId();
      if (id === null) {
        return;
      }
      const max = Number.parseInt(input.max, 10) || OWNED_MAX_COLS;
      const parsed = Number.parseInt(input.value, 10);
      const cols = Number.isInteger(parsed)
        ? Math.min(max, Math.max(OWNED_MIN_COLS, parsed))
        : OWNED_MIN_COLS;
      if (input.value !== String(cols)) {
        input.value = String(cols);
      }
      writeControlWidth(id, cols);
      // Moving the slider takes a foreign size back, same value or not.
      needsReassert = needsReassert || foreignSize;
      schedule();
    });
  };

  const initialScale = root.querySelector<HTMLInputElement>("#term-size-scale");
  if (initialScale !== null) {
    bindScale(initialScale);
  }

  // The +/− buttons resize the PTY by one step: the remembered width
  // moves cols ± STEP inside the host-accepted range (40..max), and the
  // assert sends resize{id,cols,rows} with the rows fitted to the panel at
  // the new width. Rows come from rowsFor, so narrower glyphs fit more of
  // them.
  function stepWidth(delta: number): void {
    const sessionId = deps.sessionId();
    const view = deps.terminalView();
    if (sessionId === null || !view) {
      return;
    }
    const fitted = view.ownedSize();
    const max = sliderMaxCols(fitted?.cols ?? null);
    const current = sliderCols(sessionId, fitted?.cols ?? null);
    const next = Math.min(max, Math.max(OWNED_MIN_COLS, current + delta));
    writeControlWidth(sessionId, next);
    // A press at the clamp changes nothing and sends nothing (the slider's
    // own rule); after a foreign size needsReassert still forces the send,
    // so the press takes this device's size back either way.
    needsReassert = needsReassert || foreignSize;
    assertSize(next !== current);
  }

  // Measure and send: an unchanged size is not sent again unless forced
  // (a fresh mount, where the host may hold any size, or a foreign size
  // waiting to be taken back). The slider names the cols outright; rows
  // stay fitted. The thumb syncs to the sent size, so a fresh mount shows
  // the width in effect, not a stale stop.
  function assertSize(force: boolean): void {
    if (needsReassert) {
      needsReassert = false;
      force = true;
    }
    const sessionId = deps.sessionId();
    if (sessionId === null) {
      return;
    }
    const view = deps.terminalView();
    if (!view) {
      return;
    }
    const fitted = view.ownedSize();
    if (fitted === null) {
      // A forced assert still forces once the panel is measurable: a
      // remount facing the host's old size must send its own again.
      if (force) {
        needsReassert = true;
      }
      if (retries < SIZE_MEASURE_RETRIES) {
        retries += 1;
        schedule();
      }
      return;
    }
    retries = 0;
    const width = setOwnedWidth(
      fitted,
      sliderCols(sessionId, fitted.cols),
      sliderMaxCols(fitted.cols),
    );
    // Narrower glyphs fit more rows: recount them at the chosen width.
    const size = { cols: width.cols, rows: view.rowsFor(width.cols) ?? width.rows };
    const thumb = root.querySelector<HTMLInputElement>("#term-size-scale");
    if (thumb !== null && thumb.value !== String(size.cols)) {
      thumb.value = String(size.cols);
    }
    if (!force && sameSize(lastSent, size)) {
      return;
    }
    lastSent = size;
    foreignSize = false;
    asserted.push(size);
    if (asserted.length > MAX_ASSERTED) {
      asserted.shift();
    }
    active = true;
    deps.onLocalSize(size.cols, size.rows);
    deps.onControlSize(size.cols, size.rows);
    paintScaleValue(size);
  }

  // The panel changes that move the size: its own box (a window resize, a
  // keyboard, the key bar), an orientation change and fullscreen. The
  // resize buttons never schedule: they assert at once instead.
  const watch = (): void => {
    if (unwatch !== null) {
      return;
    }
    const pane = root.querySelector<HTMLElement>("#term-pane");
    const observer =
      pane !== null && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => schedule())
        : null;
    if (pane !== null) {
      observer?.observe(pane);
      // The fit box moves on its own: the keyboard layout resizes it
      // without touching the pane (a keyboard close grows the pane, but a
      // layout class alone reshapes the fit). Watching it too re-asserts
      // the rows whenever either box moves, so a size measured from a
      // short box never gets stuck.
      const fit = pane.querySelector(".term-fit");
      if (fit !== null) {
        observer?.observe(fit);
      }
    }
    globalThis.addEventListener("resize", schedule);
    globalThis.addEventListener("orientationchange", schedule);
    document.addEventListener("fullscreenchange", schedule);
    unwatch = () => {
      observer?.disconnect();
      globalThis.removeEventListener("resize", schedule);
      globalThis.removeEventListener("orientationchange", schedule);
      document.removeEventListener("fullscreenchange", schedule);
    };
  };

  const stopWatching = (): void => {
    unwatch?.();
    unwatch = null;
    clearTimer();
  };

  // The panel is watched from the start: every layout change re-asserts
  // the fitted rows, whether from the keyboard, fullscreen, a rotation or
  // a width change.
  watch();

  return {
    latestButton,
    reassert: () => {
      const view = deps.terminalView();
      if (!view) {
        // No terminal yet: its mount re-asserts.
        return;
      }
      if (view.fitted) {
        assertSize(true);
        return;
      }
      const pending = generation;
      void view.ready().then(() => {
        if (pending === generation && deps.terminalView() === view) {
          assertSize(true);
        }
      });
    },
    schedule,
    assertNow: () => {
      needsReassert = needsReassert || foreignSize;
      assertSize(false);
    },
    handleResized: (cols, rows) => {
      const reported = { cols, rows };
      if (asserted.length > 0) {
        const index = asserted.findIndex((size) => sameSize(size, reported));
        if (index >= 0) {
          // The host confirms one of ours: drop the older ones.
          asserted = asserted.slice(index);
          return;
        }
      }
      // Another device (or the host's own TUI) set a size this device
      // never asked for: follow it in place and answer nothing back. The
      // next tap, key, button press or slider move re-asserts this
      // device's.
      foreignSize = true;
      deps.onLocalSize(cols, rows);
    },
    dispose: () => {
      // Leaving the view after asserting: release the size so the host is
      // not left on this panel's grid. A device that never asserted holds
      // nothing to give back.
      const release = active;
      active = false;
      needsReassert = false;
      foreignSize = false;
      lastSent = null;
      asserted = [];
      generation += 1;
      stopWatching();
      if (release) {
        deps.onReleaseSize();
      }
    },
  };
}
