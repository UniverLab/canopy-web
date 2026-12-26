// SPDX-License-Identifier: Apache-2.0
// The slide counter behind the key bar's Left and Right keys: a finger that
// travels sideways sends one arrow for each full 10 px, following the
// finger's direction. Pure module: no DOM, no timers.

export type ArrowDir = "left" | "right";

/** Sideways pixels per arrow, for slides and for the press threshold. */
export const SLIDE_STEP_PX = 10;

export interface SlideStep {
  /** Arrows to send, in order, each towards the finger. */
  dirs: ArrowDir[];
  /** The reference x after these arrows: it moves 10 px per arrow. */
  ref: number;
}

// The reference moves by whole steps, never to the finger's x, so no
// sideways distance is lost when the finger reverses.
export function slideArrows(ref: number, x: number): SlideStep {
  const dirs: ArrowDir[] = [];
  let at = ref;
  while (Math.abs(x - at) >= SLIDE_STEP_PX) {
    const towardsRight = x > at;
    dirs.push(towardsRight ? "right" : "left");
    at += towardsRight ? SLIDE_STEP_PX : -SLIDE_STEP_PX;
  }
  return { dirs, ref: at };
}
