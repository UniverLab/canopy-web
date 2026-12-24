// SPDX-License-Identifier: Apache-2.0
// Synthetic wheel steps for the alternate buffer. xterm turns each wheel
// event on .xterm into one mouse report (CoreMouseService.consumeWheelEvent),
// so one step is one line-mode event of ±1. The count is the step count,
// never pixels.

// The most steps one drawn frame sends, so a long flick or the latest button
// never floods the connection; the rest waits for the next frame.
export const WHEEL_STEPS_PER_FRAME = 8;

/** Dispatches |steps| wheel events on target; positive steps scroll down. */
export function dispatchWheelSteps(target: EventTarget, steps: number, clientX: number, clientY: number): void {
  if (steps === 0) {
    return;
  }
  const deltaY = steps > 0 ? 1 : -1;
  for (let sent = 0; sent < Math.abs(steps); sent += 1) {
    target.dispatchEvent(
      new WheelEvent("wheel", {
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        deltaX: 0,
        deltaY,
        clientX,
        clientY,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
}
