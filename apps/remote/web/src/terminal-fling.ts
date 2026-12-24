// SPDX-License-Identifier: Apache-2.0
// The touch momentum after a fast vertical flick, as a pure time model: each
// tick returns the finger-space distance that falls in the elapsed time, so
// the travel is the same at 60 and 120 Hz. No DOM, no rAF here: the terminal
// drives the ticks and the unit tests drive them directly.

import {
  FLING_CARRY_MAX,
  FLING_MAX_PX_PER_MS,
  FLING_STOP_PX_PER_MS,
  FLING_TIME_CONSTANT_MS,
} from "./terminal-geometry.js";

export class Fling {
  // Remaining speed in px/ms, finger space (positive is down). Kept while
  // halted, so a new flick can carry it.
  private speed = 0;
  private running = false;
  private previous = 0;

  /** True while momentum is moving the content. */
  get active(): boolean {
    return this.running;
  }

  /**
   * Starts momentum from a lifted flick at `now`. A flick in the same
   * direction as the speed still moving keeps at most FLING_CARRY_MAX of
   * the flick's own speed on top of it.
   */
  start(flick: number, now: number): void {
    const sign = Math.sign(flick);
    const carried = Math.sign(this.speed) === sign ? Math.min(Math.abs(this.speed), FLING_CARRY_MAX * Math.abs(flick)) : 0;
    const total = Math.min(Math.abs(flick) + carried, FLING_MAX_PX_PER_MS);
    this.speed = sign * total;
    this.previous = now;
    this.running = true;
  }

  /**
   * Advances to `now` and returns the finger-space distance it covers: the
   * decay integrated over the elapsed time. Stops by itself under the floor.
   */
  tick(now: number): number {
    if (!this.running) {
      return 0;
    }
    const dt = now - this.previous;
    if (!(dt > 0)) {
      return 0;
    }
    this.previous = now;
    const timeConstant = FLING_TIME_CONSTANT_MS;
    const decay = Math.exp(-dt / timeConstant);
    const distance = this.speed * timeConstant * (1 - decay);
    this.speed *= decay;
    if (Math.abs(this.speed) < FLING_STOP_PX_PER_MS) {
      this.running = false;
    }
    return distance;
  }

  /** Touch stops the movement at once; the speed stays for a carry. */
  halt(): void {
    this.running = false;
  }

  /** Forgets the speed: a touch that ends without a flick carries nothing. */
  clear(): void {
    this.speed = 0;
    this.running = false;
  }
}
