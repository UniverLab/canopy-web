// SPDX-License-Identifier: Apache-2.0
// The download share of the honeycomb: visible cells light centre-out from
// the pane, and the lit count rises with the fraction and never falls back.
import { describe, expect, it } from "vitest";
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";
import { litCount, paneFillOrder } from "../src/hive-progress.js";

/** A row of cells 1 unit wide; each map unit is 10 pane px, so centres sit at 5, 15, ... */
function row(n: number): Array<CanopyCell | null> {
  return Array.from({ length: n }, (_, i) => ({ x: i, y: 0, w: 1, h: 1, n: [] }));
}
const toPane = (x: number, y: number) => ({ x: x * 10, y: y * 10 });
const allOf = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

describe("paneFillOrder", () => {
  it("starts at the cells nearest the pane's centre and walks outwards", () => {
    // Pane 70 px wide: its centre is x = 35, the centre of cell 3.
    const order = paneFillOrder(allOf(7), row(7), toPane, 70, 10);
    expect(order[0]).toBe(3);
    expect(order.slice(1, 3)).toEqual([2, 4]);
    expect(order.slice(3, 5)).toEqual([1, 5]);
    expect(order.length).toBe(7);
  });

  it("orders only the visible cells it is given", () => {
    // Centre x = 35 is nearest cell 2 (x = 25), then cell 1, then cell 0.
    const order = paneFillOrder([0, 1, 2], row(7), toPane, 70, 10);
    expect(order).toEqual([2, 1, 0]);
  });

  it("breaks ties by lower index and gives the same order every time", () => {
    // Cells 0 and 6 are equally far from the centre: 0 comes first.
    const order = paneFillOrder(allOf(7), row(7), toPane, 70, 10);
    expect(order.indexOf(0)).toBeLessThan(order.indexOf(6));
    expect(paneFillOrder(allOf(7), row(7), toPane, 70, 10)).toEqual(order);
  });

  it("is empty when no cell is visible", () => {
    expect(paneFillOrder([], row(5), toPane, 70, 10)).toEqual([]);
  });
});

describe("litCount", () => {
  it("is none at the start and all at the end", () => {
    expect(litCount(0, 40)).toBe(0);
    expect(litCount(1, 40)).toBe(40);
  });

  it("lights the floor of the share of the visible cells", () => {
    expect([0.1, 0.25, 0.5, 0.75, 1].map((f) => litCount(f, 1095))).toEqual([
      109, 273, 547, 821, 1095,
    ]);
  });

  it("never lights fewer cells for a larger fraction", () => {
    let last = -1;
    for (let step = 0; step <= 100; step += 1) {
      const count = litCount(step / 100, 37);
      expect(count).toBeGreaterThanOrEqual(last);
      last = count;
    }
    expect(last).toBe(37);
  });

  it("ignores a non-finite or negative fraction", () => {
    expect(litCount(Number.NaN, 10)).toBe(0);
    expect(litCount(-0.5, 10)).toBe(0);
    expect(litCount(0.5, 0)).toBe(0);
  });
});
