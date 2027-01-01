// SPDX-License-Identifier: Apache-2.0
// The session view's terminal controls: the resize buttons, the key-bar
// switch, the Prompt Builder button, the fullscreen button, the latest
// button. Rendered as HTML beside the
// terminal pane (the latest button floats over the pane's bottom-right
// corner) and wired to the open TerminalView plus the shell's live
// session state.
//
// This device always owns the size: it computes the cols × rows that fit
// its own panel (TerminalView.ownedSize), resizes the local terminal to
// them and asserts them to the host, then re-asserts (debounced) whenever
// the panel changes — a resize, an orientation change, fullscreen. The
// resize buttons reach assertSize directly: they step the remembered
// width by RESIZE_STEP_COLS columns and assert at once, rows always
// staying fitted to the panel.
// The host's `resized` frame lands in handleResized: an echo of this
// device's own size is ignored, anything else is followed in place with
// no answer back (no resize ping-pong) — the next tap, key or button press
// re-asserts this device's size again.

import { icon } from "./icons-dom.js";
import { SWIPE_SETTLED, swipeHoldsSize } from "./swipe-lock.js";
import {
  OWNED_MAX_COLS,
  OWNED_MIN_COLS,
  RESIZE_STEP_COLS,
  setOwnedWidth,
} from "./terminal-geometry.js";
import type { TermSize, TerminalView } from "./terminal.js";
import { terminalFontSizeForDpr } from "./terminal-font.js";
import {
  DESKTOP_FONT_MAX,
  DESKTOP_FONT_MIN,
  PHONE_DEFAULT_COLS,
  isDesktopLayout,
  pointerIsFine,
  readControlWidth,
  readDesktopFontSize,
  readDesktopKeyBarVisible,
  readKeyBarVisible,
  writeControlWidth,
  writeDesktopFontSize,
  writeDesktopKeyBarVisible,
  writeKeyBarVisible,
} from "./terminal-prefs.js";

/**
 * The key bar's switch state on first paint: the computer layout reads
 * its own remembered choice (hidden until ever shown), anywhere else the
 * phone's choice.
 */
export function initialKeyBarVisible(): boolean {
  return isDesktopLayout() ? readDesktopKeyBarVisible() : readKeyBarVisible();
}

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

/**
 * The controls row. The Quick tool renders only when quick (the host offers
 * prompts, the person may write); the Dictate button only when dictate (the
 * host transcribes and this browser can record).
 */
export function termControlsHtml(quick = false, dictate = false): string {
  const fullscreen = fullscreenAvailable()
    ? `
        <button type="button" id="term-fullscreen" aria-pressed="false" aria-label="Enter fullscreen" title="Enter fullscreen">${icon("maximize")}</button>`
    : "";
  return `
      <div class="term-controls">
        <button type="button" id="term-zoom-out" aria-label="Show smaller text" title="Show smaller text">${icon("zoomOut")}</button>
        <button type="button" id="term-zoom-in" aria-label="Show larger text" title="Show larger text">${icon("zoomIn")}</button>
        <button
          type="button"
          id="term-keys"
          aria-pressed="${initialKeyBarVisible() ? "true" : "false"}"
          aria-label="Show terminal keys"
          title="Show or hide the terminal keys"
        >${icon("keyboard")}<span>Keys</span></button>
        <button type="button" id="term-quickinput" aria-label="Quick prompts" title="Quick prompts"${quick ? "" : " hidden"}>${icon("pencilRuler")}<span>Quick</span></button>
        <button type="button" id="term-builder" aria-label="Builder" title="Builder">${icon("blocks")}<span>Builder</span></button>
        <button type="button" id="term-copy" aria-label="Copy text" title="Copy text from the terminal (Ctrl+Shift+C)" aria-keyshortcuts="Control+Shift+C">${icon("copy")}</button>
        <button type="button" id="term-dictate" aria-label="Dictate" title="Dictate" aria-pressed="false"${dictate ? "" : " hidden"}>${icon("mic")}</button>
        <button type="button" id="term-paste" aria-label="Paste text" title="Paste text (Ctrl+V)" aria-keyshortcuts="Control+V Meta+V">${icon("clipboardPaste")}</button>${fullscreen}
      </div>`;
}

/**
 * The computer layout's topbar order for the terminal controls: smaller
 * and larger text, the Keys switch, Quick, Builder, Attach, copy,
 * dictate, paste and fullscreen. Every id stays owned by termControlsHtml
 * (Attach is created beside it by the upload view); the desktop chrome
 * only re-parents the buttons, so the wired handlers follow them.
 */
export const DESKTOP_TOOL_IDS = [
  "term-zoom-out",
  "term-zoom-in",
  "term-keys",
  "term-quickinput",
  "term-builder",
  "term-attach",
  "term-copy",
  "term-dictate",
  "term-paste",
  "term-fullscreen",
] as const;

/**
 * Move the terminal controls into the desktop topbar (host): the bottom
 * row hides in the computer layout while every action stays wired — the
 * listeners sit on the buttons themselves, so re-parenting keeps them.
 * A no-op for buttons already there or not rendered yet. Returns true
 * while at least one button is in the host.
 */
export function moveControlsToBar(root: ParentNode, host: HTMLElement): boolean {
  let moved = false;
  for (const id of DESKTOP_TOOL_IDS) {
    const button =
      root.querySelector<HTMLElement>(`#${id}`) ?? host.querySelector<HTMLElement>(`#${id}`);
    if (button === null || button.parentElement === host) {
      moved = moved || (button !== null && button.parentElement === host);
      continue;
    }
    host.append(button);
    moved = true;
  }
  return moved;
}

/**
 * Move the terminal controls back into the bottom row: the computer
 * layout no longer applies (a narrower or touch window), so the phone
 * row owns them again in their original order.
 */
export function restoreControlsToBar(root: ParentNode): void {
  const row = root.querySelector<HTMLElement>(".term-controls");
  if (!row) {
    return;
  }
  for (const id of DESKTOP_TOOL_IDS) {
    const button = root.querySelector<HTMLElement>(`#${id}`);
    if (button !== null && button.parentElement !== row) {
      row.append(button);
    }
  }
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
 * so there it shows only while the person has scrolled up more steps than
 * down since the last end (pendingUp), which a tap brings back.
 */
export function latestHidden(following: boolean, alternate: boolean, pendingUp: number): boolean {
  return alternate ? pendingUp <= 0 : following;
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

// The width's maximum: the phone bound, or the fitted cols on a wide
// screen. Kept inside the module: the buttons clamp into it, and the
// stored width is read against it.
function maxOwnedCols(fittedCols: number | null): number {
  if (!isPhoneLayout() && fittedCols !== null) {
    return Math.max(OWNED_MAX_COLS, fittedCols);
  }
  return OWNED_MAX_COLS;
}

/**
 * The width the buttons step from and send: the remembered cols inside
 * the owned range; else the phone default, or on a wide screen the cols
 * that fit the panel. Null fitted (no terminal yet) starts at the phone
 * default; the first assert sends the truth.
 */
function currentOwnedCols(sessionId: string | null, fittedCols: number | null): number {
  // The computer layout zooms the text, never the columns: the grid always
  // fills the panel, and a width remembered elsewhere does not apply.
  if (isDesktopLayout() && fittedCols !== null) {
    return Math.max(OWNED_MIN_COLS, fittedCols);
  }
  const max = maxOwnedCols(fittedCols);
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

/** The computer layout's text size now: the remembered one, or the face's own. */
export function desktopFontSize(): number {
  return readDesktopFontSize() ?? terminalFontSizeForDpr(globalThis.devicePixelRatio);
}

/**
 * Step the computer layout's terminal text size by delta px, clamped into
 * the remembered range and persisted in this browser. Returns the size
 * now showing. The readout beside the zoom buttons paints from this.
 */
export function stepDesktopFontSize(delta: number): number {
  const now = desktopFontSize();
  const px = Math.min(DESKTOP_FONT_MAX, Math.max(DESKTOP_FONT_MIN, now + delta));
  if (px !== now) {
    writeDesktopFontSize(px);
  }
  return px;
}

/** The slice of the open TerminalView the controls drive. */
export type TermControlsView = Pick<
  TerminalView,
  "scrollToLatest" | "isAlternate" | "fitted" | "ready" | "ownedSize" | "rowsFor" | "setFontSize"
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
  /** Refit the terminal to the settled layout (a swipe settled with no new size). */
  refit?: () => void;
  /** Open the Prompt Builder sheet; the controls row owns its button. */
  onBuilder: () => void;
  /** Open the quick prompts sheet; the Quick tool is shown only when allowed. */
  onQuick?: () => void;
  /** Open the Copy sheet; the controls row owns its button. */
  onCopy: () => void;
  /** Paste from the clipboard (or open the hand-paste box); the controls row owns its button. */
  onPaste: () => void;
  /** Start or stop dictation; the controls row owns its button. */
  onDictate?: () => void;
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
   * A tap, a key or a button press: re-assert this device's size at once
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
   * The computer layout's text step: Ctrl with plus grows the glyphs and
   * Ctrl with minus shrinks them by 1 px, exactly as the zoom buttons do.
   */
  stepFont: (deltaPx: 1 | -1) => void;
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
  // The +/− buttons resize the text: + steps the remembered width down
  // (fewer columns, bigger text), − steps it up (more columns, smaller
  // text), and each press asserts at once. The ids stay, so guests (who
  // render this same row) and old selectors keep working.
  root.querySelector("#term-zoom-in")?.addEventListener("click", () => stepWidth(-RESIZE_STEP_COLS));
  root.querySelector("#term-zoom-out")?.addEventListener("click", () => stepWidth(RESIZE_STEP_COLS));
  root.querySelector("#term-builder")?.addEventListener("click", () => deps.onBuilder());
  root.querySelector("#term-quickinput")?.addEventListener("click", () => deps.onQuick?.());
  root.querySelector("#term-copy")?.addEventListener("click", () => deps.onCopy());
  root.querySelector("#term-paste")?.addEventListener("click", () => deps.onPaste());
  root.querySelector("#term-dictate")?.addEventListener("click", () => deps.onDictate?.());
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
  // The computer layout remembers its own Keys choice apart from the
  // phone's, starting hidden; anywhere else the phone's choice rules.
  const desktopKeyBar = isDesktopLayout();
  const readKeyBar = desktopKeyBar ? readDesktopKeyBarVisible : readKeyBarVisible;
  const writeKeyBar = desktopKeyBar ? writeDesktopKeyBarVisible : writeKeyBarVisible;
  if (keysButton) {
    showKeyBar(readKeyBar());
    keysButton.addEventListener("click", () => {
      const next = keysButton.getAttribute("aria-pressed") !== "true";
      writeKeyBar(next);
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
      fsButton.title = active ? "Exit fullscreen" : "Enter fullscreen";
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
  // it back (tap, key, button press), never a layout settling by itself.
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

  /**
   * The computer layout's text step, shared by the zoom buttons and the
   * keyboard: 1 px per press, clamped into the remembered range, applied
   * to the open terminal and re-asserted once the face settles.
   */
  function stepFont(deltaPx: 1 | -1): void {
    const view = deps.terminalView();
    if (!view) {
      return;
    }
    const before = desktopFontSize();
    const px = stepDesktopFontSize(deltaPx);
    needsReassert = needsReassert || foreignSize;
    if (px !== before) {
      view.setFontSize(px, false);
    }
    // The renderer may apply the face a frame later: measure once settled.
    schedule();
  }

  // The +/− buttons resize the PTY by one step: the remembered width
  // moves cols ± STEP inside the host-accepted range (40..max), and the
  // assert sends resize{id,cols,rows} with the rows fitted to the panel at
  // the new width. Rows come from rowsFor, so narrower glyphs fit more of
  // them. On the computer layout they step the text size instead.
  function stepWidth(delta: number): void {
    if (isDesktopLayout()) {
      stepFont(delta < 0 ? 1 : -1);
      return;
    }
    const sessionId = deps.sessionId();
    const view = deps.terminalView();
    if (sessionId === null || !view) {
      return;
    }
    const fitted = view.ownedSize();
    const max = maxOwnedCols(fitted?.cols ?? null);
    const current = currentOwnedCols(sessionId, fitted?.cols ?? null);
    const next = Math.min(max, Math.max(OWNED_MIN_COLS, current + delta));
    writeControlWidth(sessionId, next);
    // A press at the clamp changes nothing and sends nothing; after a
    // foreign size needsReassert still forces the send, so the press takes
    // this device's size back either way.
    needsReassert = needsReassert || foreignSize;
    assertSize(next !== current);
  }

  // A button that can do nothing more shows as disabled: + at the
  // narrowest width (the text cannot get bigger), − at the widest (it
  // cannot get smaller).
  function paintZoomLimits(cols: number, max: number): void {
    // The computer layout re-parents the buttons into the topbar, outside
    // the route root: look them up document-wide so the clamps keep
    // painting there.
    const scope = root.ownerDocument ?? root;
    const zoomIn = scope.querySelector<HTMLButtonElement>("#term-zoom-in");
    const zoomOut = scope.querySelector<HTMLButtonElement>("#term-zoom-out");
    const desktop = isDesktopLayout();
    if (zoomIn !== null) {
      zoomIn.disabled = desktop ? desktopFontSize() >= DESKTOP_FONT_MAX : cols <= OWNED_MIN_COLS;
    }
    if (zoomOut !== null) {
      zoomOut.disabled = desktop ? desktopFontSize() <= DESKTOP_FONT_MIN : cols >= max;
    }
  }

  // Measure and send: an unchanged size is not sent again unless forced
  // (a fresh mount, where the host may hold any size, or a foreign size
  // waiting to be taken back). The remembered width names the cols
  // outright; rows stay fitted.
  function assertSize(force: boolean): void {
    if (needsReassert) {
      needsReassert = false;
      force = true;
    }
    // Mid-swipe or with the Session pane hidden the size holds: a forced
    // assert waits for the settled layout instead of being dropped.
    if (swipeHoldsSize(root.querySelector("#term-pane"))) {
      if (force) {
        needsReassert = true;
      }
      return;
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
    const max = maxOwnedCols(fitted.cols);
    const width = setOwnedWidth(fitted, currentOwnedCols(sessionId, fitted.cols), max);
    // Narrower glyphs fit more rows: recount them at the chosen width.
    const size = { cols: width.cols, rows: view.rowsFor(width.cols) ?? width.rows };
    paintZoomLimits(size.cols, max);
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
    // A swipe settled on a pane: the size is asserted once, from the
    // settled layout (a hidden Session pane asserts nothing).
    const panes = root.closest<HTMLElement>(".swipe-panes");
    // The settled layout refits once: a size that changed refits inside
    // the resize it sends; an unchanged size refits here, since the
    // drag's refit was held back.
    const onSettled = (): void => {
      const before = lastSent;
      assertSize(false);
      if (lastSent === before) {
        deps.refit?.();
      }
    };
    panes?.addEventListener(SWIPE_SETTLED, onSettled);
    unwatch = () => {
      observer?.disconnect();
      globalThis.removeEventListener("resize", schedule);
      globalThis.removeEventListener("orientationchange", schedule);
      document.removeEventListener("fullscreenchange", schedule);
      panes?.removeEventListener(SWIPE_SETTLED, onSettled);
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
    stepFont,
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
      // next tap, key or button press re-asserts this device's.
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
