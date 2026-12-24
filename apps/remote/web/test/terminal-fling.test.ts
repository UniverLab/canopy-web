// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { Fling } from "../src/terminal-fling.js";

// Runs a fling from `start` at a frame interval until it stops; the summed
// distance is the travel after the lift.
function travel(fling: Fling, frameMs: number, start = 0): number {
  let total = 0;
  let now = start;
  for (let frame = 0; frame < 100_000 && fling.active; frame += 1) {
    now += frameMs;
    total += fling.tick(now);
  }
  return total;
}

describe("Fling momentum", () => {
  it("travels the same distance at 60 Hz and 120 Hz, within 1 %", () => {
    const at60 = new Fling();
    at60.start(1.8, 0);
    const at120 = new Fling();
    at120.start(1.8, 0);
    const sixty = travel(at60, 1000 / 60);
    const oneTwenty = travel(at120, 1000 / 120);
    expect(sixty).toBeGreaterThan(600);
    expect(Math.abs(oneTwenty - sixty) / sixty).toBeLessThan(0.01);
  });

  it("travels about speed × 360 ms in total, and stops", () => {
    const fling = new Fling();
    fling.start(1.0, 0);
    // The tail under the 0.05 px/ms floor is dropped: about 342 of 360.
    const total = travel(fling, 16);
    expect(total).toBeGreaterThan(330);
    expect(total).toBeLessThanOrEqual(360);
    expect(fling.active).toBe(false);
    expect(fling.tick(10_000)).toBe(0);
  });

  it("travels two to two and a half times as far at twice the speed", () => {
    const slow = new Fling();
    slow.start(1.0, 0);
    const fast = new Fling();
    fast.start(2.0, 0);
    const ratio = travel(fast, 16) / travel(slow, 16);
    expect(ratio).toBeGreaterThanOrEqual(2);
    expect(ratio).toBeLessThanOrEqual(2.5);
  });

  it("slows down smoothly: each frame moves less than the one before", () => {
    const fling = new Fling();
    fling.start(1.5, 0);
    let previous = Infinity;
    let now = 0;
    while (fling.active) {
      now += 16.67;
      const distance = Math.abs(fling.tick(now));
      expect(distance).toBeLessThanOrEqual(previous + 1e-9);
      previous = distance;
    }
  });

  it("carries at most half of its own flick from a flick still moving", () => {
    const fling = new Fling();
    fling.start(1.0, 0);
    fling.tick(100);
    fling.halt();
    // Touch stopped the movement at once; a new flick the same way adds at most 0.5x.
    fling.start(1.0, 200);
    const total = travel(fling, 16, 200);
    expect(total).toBeLessThanOrEqual(1.5 * 360 * 1.01);
    expect(total).toBeGreaterThan(1.0 * 360);
  });

  it("carries nothing from the opposite direction or after clear()", () => {
    const fling = new Fling();
    fling.start(1.0, 0);
    fling.halt();
    fling.start(-1.0, 0);
    expect(travel(fling, 16)).toBeLessThan(-330);

    const cleared = new Fling();
    cleared.start(1.0, 0);
    cleared.halt();
    cleared.clear();
    cleared.start(1.0, 0);
    const total = travel(cleared, 16);
    expect(total).toBeLessThanOrEqual(360);
    expect(total).toBeGreaterThan(330);
  });

  it("halt stops the movement at once", () => {
    const fling = new Fling();
    fling.start(1.0, 0);
    fling.tick(16);
    fling.halt();
    expect(fling.active).toBe(false);
    expect(fling.tick(32)).toBe(0);
  });

  it("caps the starting speed", () => {
    const fling = new Fling();
    fling.start(50, 0);
    const total = travel(fling, 16);
    expect(total).toBeGreaterThan(6 * 330);
    expect(total).toBeLessThanOrEqual(6 * 360);
  });

  it("gives the normal buffer 40 to 50 rows for a 110 ms, 200 px flick at 18.5 px a row", () => {
    // Drag 200 px in 110 ms, then the momentum from the lifted speed.
    const fling = new Fling();
    fling.start(200 / 110, 110);
    const rows = (200 + travel(fling, 1000 / 60, 110)) / 18.5;
    expect(rows).toBeGreaterThanOrEqual(40);
    expect(rows).toBeLessThanOrEqual(50);
  });
});
