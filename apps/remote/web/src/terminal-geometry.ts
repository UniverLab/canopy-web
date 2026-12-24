// SPDX-License-Identifier: Apache-2.0
// The terminal's pure geometry: fit scales, the owned size a device
// asserts while it controls the PTY, and the touch scroll and fling math.
// No DOM, no xterm — the view and the unit tests share it. Split out of
// terminal.ts to keep the view a readable size.

// The resize buttons' step: one press narrows or widens the PTY by this
// many columns (a multiple of the stored width's own step).
export const RESIZE_STEP_COLS = 10;
// The smallest glyph height a session may render at, in CSS px.
export const MIN_GLYPH_PX = 11;

/**
 * The fitted floor: the absolute scale at which the terminal's columns
 * exactly fill the panel width. Guards to 1 while either box is unmeasured.
 */
export function fitFloor(paneWidth = 0, contentWidth = 0): number {
  if (!(paneWidth > 0 && contentWidth > 0)) {
    return 1;
  }
  return paneWidth / contentWidth;
}

export interface TermSize {
  cols: number;
  rows: number;
}

// The bounds of a size this device asserts: below them a session is
// unusable. OWNED_MAX_COLS is the phone's own maximum width; a wide
// screen raises it to the cols that fit the panel, so the measurement
// trusts a wider panel up to the absolute ceiling, above which the
// measurement itself is surely wrong.
export const OWNED_MIN_COLS = 40;
export const OWNED_MAX_COLS = 120;
export const OWNED_HARD_MAX_COLS = 500;
export const OWNED_MIN_ROWS = 5;
export const OWNED_MAX_ROWS = 200;

function clampInt(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

// The cols × rows that fit a panel of panelWidth × panelHeight CSS px with
// cells of cellWidth × cellHeight CSS px (as they render on screen), within
// the owned bounds. Null when either box is not measured yet.
export function computeOwnedSize(
  panelWidth: number,
  panelHeight: number,
  cellWidth: number,
  cellHeight: number,
): TermSize | null {
  if (!(panelWidth > 0 && panelHeight > 0 && cellWidth > 0 && cellHeight > 0)) {
    return null;
  }
  // The epsilon keeps an exact fit (336 / 8.4) from flooring one short.
  const cols = Math.floor(panelWidth / cellWidth + 1e-6);
  const rows = Math.floor(panelHeight / cellHeight + 1e-6);
  return {
    cols: clampInt(cols, OWNED_MIN_COLS, OWNED_HARD_MAX_COLS),
    rows: clampInt(rows, OWNED_MIN_ROWS, OWNED_MAX_ROWS),
  };
}

// The owner's chosen width in columns: the remembered width names cols
// directly, inside the owned maximum (the phone bound, or the fitted cols
// on a wide screen). Rows always stay fitted to the panel, so the width
// reflows without ever zooming the glyphs.
export function setOwnedWidth(size: TermSize, cols: number, maxCols = OWNED_MAX_COLS): TermSize {
  if (!Number.isFinite(cols)) {
    return { cols: size.cols, rows: size.rows };
  }
  return {
    cols: clampInt(Math.round(cols), OWNED_MIN_COLS, maxCols),
    rows: size.rows,
  };
}

// 11 CSS px of glyph at the terminal's natural row height.
export function computeMinScale(rowHeight: number): number {
  if (!(rowHeight > 0)) {
    return 1;
  }
  return MIN_GLYPH_PX / rowHeight;
}

// The fitted scale for the active buffer: the normal buffer keeps the
// width fit, while the alternate (fullscreen) buffer fits the whole frame
// — every row and column — with min(panelW/naturalW, panelH/naturalH).
export function computeFitScale(
  paneWidth: number,
  paneHeight: number,
  contentWidth: number,
  contentHeight: number,
  alternate: boolean,
): number {
  if (!alternate) {
    if (paneWidth <= 0 || contentWidth <= 0) {
      return 1;
    }
    return paneWidth / contentWidth;
  }
  if (paneWidth <= 0 || paneHeight <= 0 || contentWidth <= 0 || contentHeight <= 0) {
    return 1;
  }
  return Math.min(paneWidth / contentWidth, paneHeight / contentHeight);
}

// One-finger scroll: the first 8 px decide vertical (the terminal scrolls
// its history) or horizontal (left to the browser, which pans the pane).
export const TOUCH_GESTURE_PX = 8;

export type TouchGestureKind = "undecided" | "vertical" | "horizontal";

export function classifyTouchGesture(dx: number, dy: number): TouchGestureKind {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < TOUCH_GESTURE_PX) {
    return "undecided";
  }
  // A tie at 45 degrees scrolls the terminal.
  return Math.abs(dy) >= Math.abs(dx) ? "vertical" : "horizontal";
}

export interface TouchScrollSplit {
  pane: number; // CSS px the pane absorbs by moving its own scrollTop.
  terminal: number; // CSS px left for the terminal (the scroll remainder).
}

// Scroll chaining for one step: the pane moves first while it can still
// go in the drag's direction, the rest goes to the terminal.
// scrollDelta is positive downwards, like scrollTop and deltaY.
export function splitTouchScroll(
  scrollDelta: number,
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): TouchScrollSplit {
  if (scrollDelta === 0) {
    return { pane: 0, terminal: 0 };
  }
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const pane = Math.min(Math.max(scrollDelta, -scrollTop), maxScroll - scrollTop);
  const terminal = scrollDelta - pane;
  // Math.min/max can hand back -0 at a clamped edge; the contract is +0.
  return { pane: pane === 0 ? 0 : pane, terminal: terminal === 0 ? 0 : terminal };
}

// The terminal half of a chained scroll as xterm's deltaY: finger-space CSS px back into unscaled px.
export function touchWheelDelta(terminalPx: number, scale: number): number {
  if (!(scale > 0)) {
    return terminalPx;
  }
  return terminalPx / scale;
}

// Fling: lifting a vertical drag faster than FLING_START_PX_PER_MS (over its
// last FLING_WINDOW_MS) keeps scrolling. The momentum is a decay in time, not
// per frame: its distance is speed × FLING_TIME_CONSTANT_MS, the same at any
// refresh rate. It stops for good under FLING_STOP_PX_PER_MS.
export const FLING_WINDOW_MS = 100;
export const FLING_START_PX_PER_MS = 0.3;
export const FLING_STOP_PX_PER_MS = 0.05;
export const FLING_TIME_CONSTANT_MS = 360;
// A new flick in the same direction keeps at most this share of the speed
// still moving, so a second flick adds up to 1.5 times its own speed.
export const FLING_CARRY_MAX = 0.5;
// The fastest momentum a flick may start with, in px/ms.
export const FLING_MAX_PX_PER_MS = 6;

// The alternate buffer's touch steps: one wheel step per this many rows of
// finger travel (programs usually move about three lines per step).
export const TOUCH_ALT_ROWS_PER_STEP = 2;

export interface FlingSample {
  y: number; // Finger clientY in CSS px.
  t: number; // Event timeStamp in ms.
}

// Finger velocity over the samples' last 100 ms, in px/ms (positive down).
// Fewer than two samples in the window, or no time elapsed, means no fling.
export function flingVelocity(samples: readonly FlingSample[]): number {
  const end = samples[samples.length - 1];
  if (!end || samples.length < 2) {
    return 0;
  }
  const cutoff = end.t - FLING_WINDOW_MS;
  const start = samples.find((sample) => sample.t >= cutoff) ?? end;
  const dt = end.t - start.t;
  if (!(dt > 0)) {
    return 0;
  }
  return (end.y - start.y) / dt;
}

export function shouldStartFling(velocity: number): boolean {
  return Math.abs(velocity) > FLING_START_PX_PER_MS;
}

export function shouldContinueFling(velocity: number): boolean {
  return Math.abs(velocity) >= FLING_STOP_PX_PER_MS;
}
