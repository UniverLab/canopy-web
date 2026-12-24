// SPDX-License-Identifier: Apache-2.0
// The download share of the living honeycomb: which cells light as a file
// arrives. Cells fill from the centre outwards, so the first lit cells are
// the ones nearest the middle of the comb and the order never changes; the
// share is a pure function of the fraction, so it can only grow.

import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";

/**
 * Indices of the real cells, nearest the comb's centre first. Ties keep
 * index order, so the same geometry always fills in the same sequence.
 */
export function fillOrder(cells: Array<CanopyCell | null>): number[] {
  const real: number[] = [];
  let sumX = 0;
  let sumY = 0;
  cells.forEach((cell, index) => {
    if (cell === null) {
      return;
    }
    real.push(index);
    sumX += cell.x + cell.w / 2;
    sumY += cell.y + cell.h / 2;
  });
  if (real.length === 0) {
    return real;
  }
  const cx = sumX / real.length;
  const cy = sumY / real.length;
  const distance = (index: number): number => {
    const cell = cells[index];
    if (!cell) {
      return Number.POSITIVE_INFINITY;
    }
    return Math.hypot(cell.x + cell.w / 2 - cx, cell.y + cell.h / 2 - cy);
  };
  return real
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
