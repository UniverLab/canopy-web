// SPDX-License-Identifier: Apache-2.0
// The cols × rows a panel can show, read off the open terminal's measured
// geometry. Split out of terminal.ts to keep that file within its size
// limit; the view passes its own measurements in and keeps the methods.

import type { TermSize } from "./terminal-geometry.js";
import { computeOwnedSize } from "./terminal-geometry.js";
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

// The cols × rows that fit this device's panel at the base scale: the
// cell is measured off the open terminal (screen / grid) times the base
// scale only. Null until the terminal is open and laid out.
export function ownedSizeOf(g: GridGeometry): TermSize | null {
  const { handle, fit, pane, natural } = g;
  if (!handle || !fit || !pane || !natural || g.cols <= 0 || g.rows <= 0) {
    return null;
  }
  const base = handle.baseScale;
  const scale = base !== undefined && base > 0 ? base : 1;
  // The width comes from the fit (the pane's content width); the height
  // comes from the pane itself (the visible panel). The fit's own height
  // follows the scaled content (var(--term-visual-h)), so measuring rows
  // from it would feed the refit back into the asserted size on every
  // re-assert.
  return computeOwnedSize(
    fit.clientWidth,
    pane.clientHeight,
    (natural.width / g.cols) * scale,
    (natural.height / g.rows) * scale,
  );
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
