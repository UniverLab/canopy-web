// SPDX-License-Identifier: Apache-2.0
// The alternate buffer's touch scroll: finger travel becomes wheel steps on
// .xterm (one step per TOUCH_ALT_ROWS_PER_STEP rows, the remainder carried),
// and the steps up are counted for the latest button. A tap sends the
// pending steps back down, in frames of WHEEL_STEPS_PER_FRAME. The wheel's
// own key reports come back through onData while dispatching, so they never
// clear the count.

import { AltSteps, isKeySequence } from "./terminal-alt-steps.js";
import { TOUCH_ALT_ROWS_PER_STEP } from "./terminal-geometry.js";
import { unscalePointer } from "./terminal-touch-cell.js";
import { dispatchWheelSteps, WHEEL_STEPS_PER_FRAME } from "./terminal-wheel.js";

export class AltScroll {
  private readonly steps = new AltSteps();
  private remainder = 0;
  private frame: number | null = null;
  private dispatching = false;
  private readonly target: () => Element | null;
  private readonly onPendingChange: (pending: boolean) => void;

  /**
   * @param target the .xterm element the wheel steps are dispatched on.
   * @param onPendingChange fires when the count crosses zero.
   */
  constructor(target: () => Element | null, onPendingChange: (pending: boolean) => void) {
    this.target = target;
    this.onPendingChange = onPendingChange;
  }

  /** Steps up since the last end: the latest button shows above zero. */
  get pendingUp(): number {
    return this.steps.pending;
  }

  /**
   * One touch move in the alternate buffer. px is the scroll in finger-space
   * CSS px (negative scrolls up); rowPx is one row's size on screen.
   */
  scrollBy(px: number, rowPx: number, clientX: number, clientY: number): void {
    if (!(rowPx > 0)) {
      return;
    }
    this.remainder += px / (rowPx * TOUCH_ALT_ROWS_PER_STEP);
    const whole = Math.trunc(this.remainder);
    if (whole === 0) {
      return;
    }
    this.remainder -= whole;
    this.update(() => {
      if (whole < 0) {
        this.steps.addUp(-whole);
      } else {
        this.steps.addDown(whole);
      }
    });
    this.send(whole, clientX, clientY);
  }

  /** Typed text returns to the end; control sequences and wheel reports do not. */
  handleInput(data: string): void {
    if (this.dispatching || isKeySequence(data)) {
      return;
    }
    this.update(() => this.steps.clear());
  }

  /** Sends the pending steps back down and clears the count. */
  latest(): void {
    const pending = this.steps.pending;
    this.update(() => this.steps.clear());
    const point = this.centre();
    this.sendDown(pending, point.x, point.y);
  }

  /** Leaving the alternate buffer: no pending steps, no queued frames. */
  clear(): void {
    this.cancel();
    this.update(() => this.steps.clear());
  }

  /** Dispose: forgets everything without reporting a change. */
  reset(): void {
    this.cancel();
    this.steps.clear();
    this.remainder = 0;
  }

  private sendDown(remaining: number, x: number, y: number): void {
    const frames = globalThis.requestAnimationFrame;
    if (remaining <= WHEEL_STEPS_PER_FRAME || typeof frames !== "function") {
      this.send(remaining, x, y);
      return;
    }
    this.send(WHEEL_STEPS_PER_FRAME, x, y);
    const left = remaining - WHEEL_STEPS_PER_FRAME;
    this.frame = frames(() => {
      this.frame = null;
      this.sendDown(left, x, y);
    });
  }

  private send(steps: number, x: number, y: number): void {
    const target = this.target();
    if (!target) {
      return;
    }
    this.dispatching = true;
    try {
      // The wheel's client point back in the host's unscaled space: the
      // touch travelled in scaled finger space, and xterm maps with its
      // natural cell size. Synthetic events bypass the fit's pointer binder
      // (it only corrects trusted events), so the mapping happens here.
      const point = unscalePointer(x, y, target, Number(target.closest<HTMLElement>(".term-fit")?.dataset.scale));
      dispatchWheelSteps(target, steps, point.x, point.y);
    } finally {
      this.dispatching = false;
    }
  }

  private cancel(): void {
    if (this.frame !== null) {
      globalThis.cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  private centre(): { x: number; y: number } {
    const rect = this.target()?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : { x: 0, y: 0 };
  }

  // Reports a change only when the count crosses zero, not on every step.
  private update(change: () => void): void {
    const before = this.steps.pending > 0;
    change();
    const after = this.steps.pending > 0;
    if (before !== after) {
      this.onPendingChange(after);
    }
  }
}
