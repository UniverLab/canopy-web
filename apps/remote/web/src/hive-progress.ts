// SPDX-License-Identifier: Apache-2.0
// The download share of the living honeycomb: which visible cells light as
// a file arrives. Cells fill from the centre of the pane outwards, so the
// lit area grows as a circle. The order depends only on the pane and the
// visible cells, and the lit count only on the fraction, so the share can
// only grow while the pane keeps its size.

import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";
import type { PanePoint } from "./hive-seed.js";

/**
 * The visible cells (indices), nearest the pane's centre first. Distance is
 * measured on screen: `toPane` maps a map-unit point to pane px. Ties keep
 * index order, so the same pane always fills in the same sequence.
 */
export function paneFillOrder(
  visible: number[],
  cells: Array<CanopyCell | null>,
  toPane: (x: number, y: number) => PanePoint,
  paneW: number,
  paneH: number,
): number[] {
  const cx = paneW / 2;
  const cy = paneH / 2;
  const distance = (index: number): number => {
    const cell = cells[index];
    if (!cell) {
      return Number.POSITIVE_INFINITY;
    }
    const p = toPane(cell.x + cell.w / 2, cell.y + cell.h / 2);
    return Math.hypot(p.x - cx, p.y - cy);
  };
  return visible
    .map((index) => ({ index, d: distance(index) }))
    .sort((a, b) => a.d - b.d || a.index - b.index)
    .map((entry) => entry.index);
}

/**
 * How many of `total` cells are lit at a download fraction: none at 0,
 * all at 1, never more for a smaller fraction.
 */
export function litCount(fraction: number, total: number): number {
  if (!Number.isFinite(fraction) || fraction <= 0 || total <= 0) {
    return 0;
  }
  if (fraction >= 1) {
    return total;
  }
  return Math.min(total, Math.floor(fraction * total));
}
