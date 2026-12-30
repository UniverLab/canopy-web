// SPDX-License-Identifier: Apache-2.0
// The cols × rows a panel can show, read off the open terminal's measured
// geometry. Split out of terminal.ts to keep that file within its size
// limit; the view passes its own measurements in and keeps the methods.

import type { TermSize } from "./terminal-geometry.js";
import {
  OWNED_MAX_COLS,
  OWNED_MIN_COLS,
  computeOwnedSize,
} from "./terminal-geometry.js";
import type { TerminalHandle } from "./terminal-handle.js";

/** What the view has measured: the open handle, its fit and pane boxes, the
 * grid it runs, and the natural (unscaled) size of the rendered screen. */
export interface GridGeometry {
  handle: TerminalHandle | null;
  fit: HTMLElement | null;
  pane: HTMLElement | null;
  cols: number;
  rows: number;
  natural: { width: number; height: number } | null;
}

// The cols × rows that fit this device's panel: the cell is measured off
// the open terminal (screen / grid) at its final size — the terminal
// draws unscaled, so no base scale applies. Null until the terminal is
// open and laid out.
export function ownedSizeOf(g: GridGeometry): TermSize | null {
  const { handle, fit, pane, natural } = g;
  if (!handle || !fit || !pane || !natural || g.cols <= 0 || g.rows <= 0) {
    return null;
  }
  // The width comes from the fit (the pane's content width); the height
  // comes from the pane itself (the visible panel). The fit's own height
  // follows the scaled content (var(--term-visual-h)), so measuring rows
  // from it would feed the refit back into the asserted size on every
  // re-assert.
  return computeOwnedSize(
    fit.clientWidth,
    pane.clientHeight,
    natural.width / g.cols,
    natural.height / g.rows,
  );
}

// The columns that fit a width of fitWidth CSS px with cells of cellWidth
// CSS px: the computer layout's refit fits by columns, never by scale, so
// the mouse maps unscaled cells and the selection is exact. Clamped to the
// owned column bounds; falls back to the current count while unmeasured.
export function desktopColsForWidth(
  fitWidth: number,
  cellWidth: number,
  currentCols: number,
): number {
  if (!(fitWidth > 0 && cellWidth > 0 && currentCols > 0)) {
    return currentCols;
  }
  // The epsilon keeps an exact fit from flooring one short.
  const cols = Math.floor(fitWidth / cellWidth + 1e-6);
  if (!Number.isFinite(cols)) {
    return currentCols;
  }
  return Math.min(OWNED_MAX_COLS, Math.max(OWNED_MIN_COLS, cols));
}

// Refit the computer layout at its final size: no transform anywhere,
// the terminal fills the layout width, and the grid fits by columns so
// the mouse maps unscaled cells and the selection is exact. Returns the
// column count the view keeps (the resized count, or the current one).
export function refitDesktopLayout(args: {
  fit: HTMLElement;
  scaler: HTMLElement;
  host: HTMLElement;
  pane: HTMLElement | null;
  fitWidth: number;
  naturalWidth: number;
  naturalHeight: number;
  rowHeight: number;
  cols: number;
  rows: number;
  alternate: boolean;
  resize?: (cols: number, rows: number) => void;
}): number {
  const { fit, scaler, host, pane } = args;
  host.style.transform = "";
  scaler.style.transform = "";
  fit.style.transform = "";
  const cellWidth = args.cols > 0 ? args.naturalWidth / args.cols : 0;
  const cols = desktopColsForWidth(args.fitWidth, cellWidth, args.cols);
  if (cols !== args.cols) {
    args.resize?.(cols, args.rows);
  }
  const widthPx = args.fitWidth > 0 ? args.fitWidth : args.naturalWidth;
  host.style.width = `${widthPx}px`;
  scaler.style.width = `${widthPx}px`;
  scaler.style.height = `${args.naturalHeight}px`;
  fit.dataset.scale = "1";
  fit.dataset.buffer = args.alternate ? "alternate" : "normal";
  fit.dataset.rowHeight = `${args.rowHeight}`;
  pane?.style.setProperty("--term-visual-h", `${args.naturalHeight}px`);
  pane?.parentElement?.style.setProperty("--term-row-px", `${args.rowHeight}px`);
  if (pane) {
    pane.scrollLeft = 0;
  }
  return cols;
}

// The rows that fill the panel once `cols` columns are fitted to its
// width. Null until measured, and on the wide layout.
export function rowsForFit(g: GridGeometry, cols: number): number | null {
  if (globalThis.matchMedia?.("(max-width: 639px)").matches !== true) {
    return null;
  }
  const { fit, natural } = g;
  if (!fit || !natural || g.cols <= 0 || g.rows <= 0 || cols <= 0) {
    return null;
  }
  const cellWidth = natural.width / g.cols;
  const scale = fit.clientWidth / (cellWidth * cols);
  const size = computeOwnedSize(
    fit.clientWidth,
    fit.clientHeight,
    cellWidth * scale,
    (natural.height / g.rows) * scale,
  );
  return size?.rows ?? null;
}
