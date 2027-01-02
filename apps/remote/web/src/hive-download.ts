// SPDX-License-Identifier: Apache-2.0
// The download share of the loading hive: the live cellular automaton
// masked to the cells the download has already reached. New cells enter
// lit at the loaded edge, then follow the normal rule (switch off and
// feed the automaton inward), so each progress step is a wave born at
// the edge. Loaded cells keep a barely visible base so the loaded area
// stays located when the download stalls; this module never seeds
// activity on its own. Other modes reuse stepCells unchanged.

import { DYING, ON } from "../../../../packages/look/fondo/canopy.js";
import { litCount } from "./hive-progress.js";

/** Barely visible floor locating the loaded area when the download stalls. */
export const LOADED_BASE = 0.09;
/** Full brightness of a lit (ON) loaded cell. */
export const LIT_LEVEL = 0.55;

/** Birth chance with exactly two lit neighbours, mirroring stepCells. */
const BIRTH = 0.8;

/**
 * Grow the loaded set in pane-centre order up to the share; the set only
 * grows, and each new edge cell enters lit so the step is a wave born at
 * the edge. Returns the loaded count.
 */
export function topUpLoaded(
  order: number[],
  filled: Uint8Array,
  state: Uint8Array,
  fraction: number,
): number {
  const target = litCount(fraction, order.length);
  let have = 0;
  for (const k of order) {
    if (k !== undefined && filled[k] === 1) {
      have += 1;
    }
  }
  for (const k of order) {
    if (have >= target) {
      break;
    }
    if (k === undefined || filled[k] === 1) {
      continue;
    }
    filled[k] = 1;
    state[k] = ON;
    have += 1;
  }
  return have;
}

/** Settle every cell to the dim base (loaded) or dark (unloaded). */
export function settleToBase(
  cells: Array<{ n: number[] } | null>,
  filled: Uint8Array,
  vis: Float32Array,
  pulse: Float32Array,
): void {
  for (let k = 0; k < cells.length; k++) {
    if (!cells[k]) {
      continue;
    }
    vis[k] = filled[k] === 1 ? LOADED_BASE : 0;
    pulse[k] = 0;
  }
}

/**
 * Ease the download comb one step: loaded cells aim for the lit edge or
 * the dim base, unloaded cells stay dark. True while any cell shows.
 */
export function easeDownloadLevels(
  cells: Array<{ n: number[] } | null>,
  state: Uint8Array,
  filled: Uint8Array,
  vis: Float32Array,
  pulse: Float32Array,
  steps: number,
): boolean {
  let litAny = false;
  for (let k = 0; k < cells.length; k++) {
    if (!cells[k]) {
      continue;
    }
    const target = filled[k] === 1 ? (state[k] === ON ? LIT_LEVEL : LOADED_BASE) : 0;
    const rate = target > vis[k] ? 0.5 : 0.08;
    vis[k] += (target - vis[k]) * (1 - Math.pow(1 - rate, steps));
    pulse[k] *= Math.pow(0.86, steps);
    if (vis[k] >= 0.01 || pulse[k] >= 0.01) {
      litAny = true;
    }
  }
  return litAny;
}

/**
 * One automaton step confined to the loaded cells: a masked copy of
 * stepCells (packages/look/fondo/canopy.ts) that never lights a cell
 * outside `filled` and only counts lit neighbours that are loaded too.
 */
export function stepLoaded(
  state: Uint8Array,
  next: Uint8Array,
  cells: Array<{ n: number[] } | null>,
  filled: Uint8Array,
  rand: () => number = Math.random,
): Uint8Array {
  for (let k = 0; k < state.length; k++) {
    const cell = cells[k];
    if (!cell || filled[k] !== 1) {
      next[k] = 0;
      continue;
    }
    if (state[k] === ON) {
      next[k] = DYING;
    } else if (state[k] === DYING) {
      next[k] = 0;
    } else {
      let on = 0;
      for (const j of cell.n) {
        if (filled[j] === 1 && state[j] === ON) {
          on++;
        }
      }
      next[k] = on === 2 && rand() < BIRTH ? ON : 0;
    }
  }
  return next;
}
