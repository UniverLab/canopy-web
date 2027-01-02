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

function scalerPadding(el: HTMLElement | null): { x: number; y: number } {
  if (!el || typeof globalThis.getComputedStyle !== "function") {
    return { x: 0, y: 0 };
  }
  const style = globalThis.getComputedStyle(el);
  return {
    x: (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0),
    y: (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0),
  };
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
  const pad = scalerPadding(fit.querySelector<HTMLElement>(".term-scale"));
  // The width comes from the fit (the pane's content width); the height
  // comes from the pane itself (the visible panel). The fit's own height
  // follows the scaled content (var(--term-visual-h)), so measuring rows
  // from it would feed the refit back into the asserted size on every
  // re-assert.
  return computeOwnedSize(
    Math.max(0, fit.clientWidth - pad.x),
    Math.max(0, pane.clientHeight - pad.y),
    natural.width / g.cols,
    natural.height / g.rows,
  );
}

// Lay out the computer layout at its final size: no transform anywhere, so
// the mouse maps unscaled cells and the selection is exact. The grid is
// never touched here: its columns are the session's own, and an xterm
// narrower than the PTY would wrap every line the program draws. A grid
// wider than the panel scrolls inside the pane.
export function refitDesktopLayout(args: {
  fit: HTMLElement;
  scaler: HTMLElement;
  host: HTMLElement;
  pane: HTMLElement | null;
  fitWidth: number;
  naturalWidth: number;
  naturalHeight: number;
  rowHeight: number;
  alternate: boolean;
}): void {
  const { fit, scaler, host, pane } = args;
  host.style.transform = "";
  scaler.style.transform = "";
  fit.style.transform = "";
  const pad = scalerPadding(scaler);
  const widthPx = Math.max(Math.max(0, args.fitWidth - pad.x), args.naturalWidth);
  host.style.width = `${widthPx}px`;
  scaler.style.width = `${widthPx + pad.x}px`;
  scaler.style.height = `${args.naturalHeight + pad.y}px`;
  fit.dataset.scale = "1";
  fit.dataset.buffer = args.alternate ? "alternate" : "normal";
  fit.dataset.rowHeight = `${args.rowHeight}`;
  pane?.style.setProperty("--term-visual-h", `${args.naturalHeight + pad.y}px`);
  pane?.parentElement?.style.setProperty("--term-row-px", `${args.rowHeight}px`);
  if (pane) {
    pane.scrollLeft = 0;
  }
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
