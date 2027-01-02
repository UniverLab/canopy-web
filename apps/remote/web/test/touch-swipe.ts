// SPDX-License-Identifier: Apache-2.0
// A one-finger swipe dispatched inside the page as synthetic TouchEvents:
// touchstart, two touchmoves, touchend, all on the element under the
// finger (real touches retarget every event at the touchstart target).
// The whole gesture dispatches synchronously inside one evaluate, so no
// CDP roundtrip lands between the touchstart and the touchend: the
// gesture stays far inside the swipe time budget even on a loaded
// machine, and no refit can interleave mid-gesture. Synthetic events
// never start a native scroll, so this driver covers pane switches; the
// specs that assert the native pan itself still drive CDP. The swipe
// guards under test (thresholds, direction, pan room) read layout, not
// event trustedness, so they still genuinely run.
import type { Page } from "@playwright/test";

export interface TouchPoint {
  x: number;
  y: number;
}

/** The start target and pinned clock of the held gesture, so the release retargets like a real touch and stays inside SWIPE_MAX_MS. */
declare global {
  interface Window {
    __touchSwipeTarget?: EventTarget | null;
    __touchSwipeClock?: { origNow: () => number; now: number };
  }
}

/**
 * One finger from `from` to `to`: touchstart, a move halfway, a move to
 * `to`, then the release, all synchronously.
 */
export async function touchSwipe(page: Page, from: TouchPoint, to: TouchPoint): Promise<void> {
  await page.evaluate(
    ([fx, fy, tx, ty]) => {
      const target = document.elementFromPoint(fx, fy) ?? document.body;
      const touch = (x: number, y: number): Touch =>
        new Touch({ identifier: 1, target, clientX: x, clientY: y });
      const fire = (type: string, touches: Touch[], changed: Touch[]): void => {
        target.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches,
            targetTouches: touches,
            changedTouches: changed,
          }),
        );
      };
      const start = touch(fx, fy);
      fire("touchstart", [start], [start]);
      for (const step of [0.5, 1]) {
        const move = touch(fx + (tx - fx) * step, fy + (ty - fy) * step);
        fire("touchmove", [move], [move]);
      }
      const end = touch(tx, ty);
      fire("touchend", [], [end]);
    },
    [from.x, from.y, to.x, to.y],
  );
}

/**
 * The first half of a gesture: pin `Date.now` (the clock `swipe-pane.ts`
 * reads), then dispatch touchstart and the moves to `to`, with the finger
 * still down. Pair with `touchRelease` once the held assertions ran so
 * real-time pauses while held cannot push the release past `SWIPE_MAX_MS`.
 */
export async function touchHold(page: Page, from: TouchPoint, to: TouchPoint): Promise<void> {
  await page.evaluate(
    ([fx, fy, tx, ty]) => {
      if (!window.__touchSwipeClock) {
        const origNow = Date.now;
        const clock = { origNow, now: origNow.call(Date) };
        window.__touchSwipeClock = clock;
        Date.now = () => clock.now;
      }
      const target = document.elementFromPoint(fx, fy) ?? document.body;
      window.__touchSwipeTarget = target;
      const touch = (x: number, y: number): Touch =>
        new Touch({ identifier: 1, target, clientX: x, clientY: y });
      const fire = (type: string, touches: Touch[], changed: Touch[]): void => {
        target.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches,
            targetTouches: touches,
            changedTouches: changed,
          }),
        );
      };
      const start = touch(fx, fy);
      fire("touchstart", [start], [start]);
      for (const step of [0.5, 1]) {
        const move = touch(fx + (tx - fx) * step, fy + (ty - fy) * step);
        fire("touchmove", [move], [move]);
      }
    },
    [from.x, from.y, to.x, to.y],
  );
}

/**
 * Lift the finger held by `touchHold`: advance the pinned `Date.now` by
 * 100 ms, dispatch optional moves through `via` and the release at `at`
 * on the gesture's own start target, then restore `Date.now`.
 */
export async function touchRelease(page: Page, at: TouchPoint, via: TouchPoint[] = []): Promise<void> {
  await page.evaluate(
    ([ax, ay, stops]: [number, number, TouchPoint[]]) => {
      const target =
        (window.__touchSwipeTarget as EventTarget | null | undefined) ??
        document.elementFromPoint(ax, ay) ??
        document.body;
      window.__touchSwipeTarget = undefined;
      const clock = window.__touchSwipeClock;
      if (clock) {
        clock.now += 100;
      }
      try {
        const touch = (x: number, y: number): Touch =>
          new Touch({ identifier: 1, target, clientX: x, clientY: y });
        const fire = (type: string, touches: Touch[], changed: Touch[]): void => {
          target.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches,
              targetTouches: touches,
              changedTouches: changed,
            }),
          );
        };
        for (const stop of stops) {
          const move = touch(stop.x, stop.y);
          fire("touchmove", [move], [move]);
        }
        const end = touch(ax, ay);
        fire("touchend", [], [end]);
      } finally {
        if (clock) {
          Date.now = clock.origNow;
          window.__touchSwipeClock = undefined;
        }
      }
    },
    [at.x, at.y, via] as [number, number, TouchPoint[]],
  );
}
