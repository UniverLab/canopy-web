// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AltScroll } from "../src/terminal-alt-scroll.js";
import { AltSteps, isKeySequence } from "../src/terminal-alt-steps.js";
import { Fling } from "../src/terminal-fling.js";

// Wheel events a touch scroll sent to .xterm, with the sign of each step.
function harness() {
  const target = document.createElement("div");
  const events: number[] = [];
  target.addEventListener("wheel", (ev) => events.push(Math.sign((ev as WheelEvent).deltaY)));
  const changes: boolean[] = [];
  const scroll = new AltScroll(
    () => target,
    (pending) => changes.push(pending),
  );
  return { scroll, events, changes };
}

const ROW_PX = 18.5;

describe("AltSteps", () => {
  it("counts steps up net of steps down, never below zero", () => {
    const steps = new AltSteps();
    steps.addUp(3);
    steps.addDown(1);
    expect(steps.pending).toBe(2);
    steps.addDown(5);
    expect(steps.pending).toBe(0);
    steps.addUp(1);
    expect(steps.pending).toBe(1);
    steps.clear();
    expect(steps.pending).toBe(0);
  });

  it("treats arrow keys and other control sequences as no input", () => {
    expect(isKeySequence("\x1b[A")).toBe(true);
    expect(isKeySequence("hello\r")).toBe(false);
  });
});

describe("AltScroll touch steps", () => {
  it("sends one step per two rows of finger travel and carries the rest", () => {
    const { scroll, events } = harness();
    // A slow drag of 200 px in 2 px moves: 200 / (18.5 × 2) ≈ 5.4 steps.
    for (let moved = 0; moved < 200; moved += 2) {
      scroll.scrollBy(-2, ROW_PX, 0, 0);
    }
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.length).toBeLessThanOrEqual(6);
    expect(events.every((sign) => sign === -1)).toBe(true);
  });

  it("a very slow drag still advances, one step after enough travel", () => {
    const { scroll, events } = harness();
    for (let moved = 0; moved < 40; moved += 1) {
      scroll.scrollBy(1, ROW_PX, 0, 0);
    }
    expect(events.length).toBe(1);
    expect(events[0]).toBe(1);
  });

  it("a 110 ms, 200 px flick sends 22 to 28 steps in total, drag and momentum together", () => {
    const { scroll, events } = harness();
    const drag = -200 / 110; // px per ms, up
    for (let t = 0; t < 110; t += 1000 / 60) {
      scroll.scrollBy(drag * (1000 / 60), ROW_PX, 0, 0);
    }
    const fling = new Fling();
    fling.start(drag, 110);
    let now = 110;
    while (fling.active) {
      now += 1000 / 60;
      scroll.scrollBy(fling.tick(now), ROW_PX, 0, 0);
    }
    expect(events.length).toBeGreaterThanOrEqual(22);
    expect(events.length).toBeLessThanOrEqual(28);
  });

  it("the same flick at 120 Hz sends the same steps, within one", () => {
    const run = (frameMs: number): number => {
      const { scroll, events } = harness();
      const drag = -200 / 110;
      for (let t = 0; t < 110; t += frameMs) {
        scroll.scrollBy(drag * frameMs, ROW_PX, 0, 0);
      }
      const fling = new Fling();
      fling.start(drag, 110);
      let now = 110;
      while (fling.active) {
        now += frameMs;
        scroll.scrollBy(fling.tick(now), ROW_PX, 0, 0);
      }
      return events.length;
    };
    expect(Math.abs(run(1000 / 60) - run(1000 / 120))).toBeLessThanOrEqual(1);
  });

  it("counts steps up for the latest button and reports only zero crossings", () => {
    const { scroll, changes } = harness();
    expect(scroll.pendingUp).toBe(0);
    scroll.scrollBy(-ROW_PX * 2 * 3, ROW_PX, 0, 0);
    expect(scroll.pendingUp).toBe(3);
    scroll.scrollBy(-ROW_PX * 2, ROW_PX, 0, 0);
    expect(changes).toEqual([true]);
    scroll.handleInput("q");
    expect(scroll.pendingUp).toBe(0);
    expect(changes).toEqual([true, false]);
  });

  it("returns to the end with one burst of steps down and hides the count", () => {
    const { scroll, events, changes } = harness();
    scroll.scrollBy(-ROW_PX * 2 * 4, ROW_PX, 0, 0);
    events.length = 0;
    scroll.latest();
    expect(events).toEqual([1, 1, 1, 1]);
    expect(scroll.pendingUp).toBe(0);
    expect(changes).toEqual([true, false]);
  });

  it("ignores key sequences and its own wheel reports", () => {
    const { scroll } = harness();
    scroll.scrollBy(-ROW_PX * 2 * 2, ROW_PX, 0, 0);
    scroll.handleInput("\x1b[A");
    expect(scroll.pendingUp).toBe(2);
    scroll.latest();
    expect(scroll.pendingUp).toBe(0);
  });

  it("clear and reset forget the count", () => {
    const { scroll, changes } = harness();
    scroll.scrollBy(-ROW_PX * 2 * 2, ROW_PX, 0, 0);
    scroll.clear();
    expect(scroll.pendingUp).toBe(0);
    expect(changes).toEqual([true, false]);
    scroll.scrollBy(-ROW_PX * 2, ROW_PX, 0, 0);
    scroll.reset();
    expect(scroll.pendingUp).toBe(0);
    // reset is silent: no change reported.
    expect(changes).toEqual([true, false, true]);
  });
});
