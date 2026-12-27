// SPDX-License-Identifier: Apache-2.0
// The step bar of a graph row: the per-node states of the running spec
// laid out as segments no wider than STEP_BAR_MAX_SEGMENTS, plus the
// accessible name the bar carries. Pure module: no DOM, no network. The
// TUI card draws one segment per step too; this is the phone's copy of
// its merge rule.

import type { NodeStateWord } from "./graphs-protocol.js";

/** The most segments a bar draws; a longer path merges steps to fit. */
export const STEP_BAR_MAX_SEGMENTS = 16;

/** One drawn segment: its state, the first node it covers and how many. */
export interface StepSegment {
  state: NodeStateWord;
  /** Path index of the first node the segment covers. */
  first: number;
  /** Nodes the segment covers. */
  count: number;
  /** Path distance from the current node to the segment's nearest node. */
  distance: number;
}

/** The current node: the first node that is current or waiting, else the first. */
export function currentIndex(states: readonly NodeStateWord[]): number {
  const index = states.findIndex((state) => state === "current" || state === "approval");
  return index === -1 ? 0 : index;
}

/** Distance from the current node to the nearest node of [first, last]. */
function segmentDistance(first: number, last: number, current: number): number {
  if (first <= current && current <= last) {
    return 0;
  }
  return Math.min(Math.abs(first - current), Math.abs(last - current));
}

function singleNode(state: NodeStateWord, index: number, current: number): StepSegment {
  return { state, first: index, count: 1, distance: Math.abs(index - current) };
}

function mergeSegments(left: StepSegment, right: StepSegment, current: number): StepSegment {
  const first = left.first;
  const last = right.first + right.count - 1;
  return {
    state: left.state,
    first,
    count: right.first + right.count - left.first,
    distance: segmentDistance(first, last, current),
  };
}

/** The adjacent pair of `state` segments whose smaller distance is greatest;
 * a tie goes to the earlier pair. -1 when no such pair is left. */
function bestPair(segments: StepSegment[], state: NodeStateWord): number {
  let best = -1;
  let bestDistance = -1;
  for (let i = 0; i + 1 < segments.length; i++) {
    const left = segments[i];
    const right = segments[i + 1];
    if (left.state !== state || right.state !== state) {
      continue;
    }
    const smaller = Math.min(left.distance, right.distance);
    if (smaller > bestDistance) {
      best = i;
      bestDistance = smaller;
    }
  }
  return best;
}

/** Merges `state` pairs until the bar fits or no such pair is left. */
function mergeState(segments: StepSegment[], state: NodeStateWord, current: number): StepSegment[] {
  let result = segments;
  while (result.length > STEP_BAR_MAX_SEGMENTS) {
    const pair = bestPair(result, state);
    if (pair === -1) {
      break;
    }
    const merged = mergeSegments(result[pair], result[pair + 1], current);
    result = [...result.slice(0, pair), merged, ...result.slice(pair + 2)];
  }
  return result;
}

/** One segment per state present, covering all of that state's nodes. */
function oneSegmentPerState(states: readonly NodeStateWord[], current: number): StepSegment[] {
  const order: NodeStateWord[] = ["current", "approval", "passed", "pending"];
  const segments: StepSegment[] = [];
  for (const state of order) {
    const indexes = states.flatMap((word, index) => (word === state ? [index] : []));
    if (indexes.length === 0) {
      continue;
    }
    const first = indexes[0];
    const last = indexes[indexes.length - 1];
    segments.push({ state, first, count: indexes.length, distance: segmentDistance(first, last, current) });
  }
  return segments;
}

/**
 * The bar's segments for a spec's node states. Up to STEP_BAR_MAX_SEGMENTS
 * nodes every node is one segment. Beyond that, adjacent `passed` pairs
 * merge first, then adjacent `pending` pairs, always the pair whose smaller
 * distance from the current node is greatest. Segments of different states
 * never merge, so the current node's segment keeps its own count. If still
 * too many, the bar falls back to one segment per state present.
 */
export function layoutSteps(states: readonly NodeStateWord[]): StepSegment[] {
  const current = currentIndex(states);
  const singles = states.map((state, index) => singleNode(state, index, current));
  if (singles.length <= STEP_BAR_MAX_SEGMENTS) {
    return singles;
  }
  const merged = mergeState(mergeState(singles, "passed", current), "pending", current);
  if (merged.length <= STEP_BAR_MAX_SEGMENTS) {
    return merged;
  }
  return oneSegmentPerState(states, current);
}

/** The bar's accessible name, built from the full list of states. */
export function stepBarLabel(states: readonly NodeStateWord[]): string {
  const done = states.filter((state) => state === "passed").length;
  let label = `${done} of ${states.length} steps done`;
  const index = currentIndex(states);
  const node = states[index];
  if (node === "current") {
    label += `, step ${index + 1} running`;
  } else if (node === "approval") {
    label += `, step ${index + 1} waiting for approval`;
  }
  return label;
}
