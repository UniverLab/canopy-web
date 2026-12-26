// SPDX-License-Identifier: Apache-2.0
// Pure seeding helpers for the loading hive: which cells sit inside the
// visible pane, how to light them as adjacent pairs (a lone cell always
// dies in the automaton's rules), and a sparse still scatter for reduced
// motion. No DOM, no timers: the hive decides when to call them.
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";

/** Reduced motion: about one visible cell in this many is lit. */
const SCATTER_ONE_IN = 25;
const SCATTER_MIN = 0.15;
const SCATTER_MAX = 0.4;

export interface PanePoint {
  x: number;
  y: number;
}

/**
 * Indices of the cells whose centre falls inside a pane of `paneW` by
 * `paneH` CSS px. `toPane` maps a map-unit point to pane px.
 */
export function visibleCells(
  cells: Array<CanopyCell | null>,
  paneW: number,
  paneH: number,
  toPane: (x: number, y: number) => PanePoint,
): number[] {
  const out: number[] = [];
  for (let k = 0; k < cells.length; k++) {
    const cell = cells[k];
    if (!cell) {
      continue;
    }
    const p = toPane(cell.x + cell.w / 2, cell.y + cell.h / 2);
    if (p.x >= 0 && p.x <= paneW && p.y >= 0 && p.y <= paneH) {
      out.push(k);
    }
  }
  return out;
}

/**
 * `n` groups of lit cells: each a visible cell and one of its neighbours
 * that is also visible. Cells are never reused across groups. Groups
 * that cannot be formed (no free visible neighbour) are skipped.
 */
export function seedGroups(
  cells: Array<CanopyCell | null>,
  visible: number[],
  n: number,
  rand: () => number = Math.random,
): Array<[number, number]> {
  const inView = new Set(visible);
  const taken = new Set<number>();
  const groups: Array<[number, number]> = [];
  const pool = visible.slice();
  let guard = pool.length * 4;
  while (groups.length < n && pool.length > 0 && guard-- > 0) {
    const pick = (rand() * pool.length) | 0;
    const a = pool[pick];
    if (a === undefined) {
      break;
    }
    pool.splice(pick, 1);
    if (taken.has(a) || !cells[a]) {
      continue;
    }
    const free = (cells[a]?.n ?? []).filter((j) => inView.has(j) && !taken.has(j) && cells[j]);
    if (free.length === 0) {
      continue;
    }
    const b = free[(rand() * free.length) | 0];
    if (b === undefined) {
      continue;
    }
    taken.add(a);
    taken.add(b);
    groups.push([a, b]);
  }
  return groups;
}

/** A still scatter for reduced motion: pairs of [cell, level] for ~1 visible cell in 25. */
export function scatter(
  visible: number[],
  rand: () => number = Math.random,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const k of visible) {
    if (rand() * SCATTER_ONE_IN < 1) {
      out.push([k, SCATTER_MIN + rand() * (SCATTER_MAX - SCATTER_MIN)]);
    }
  }
  return out;
}
