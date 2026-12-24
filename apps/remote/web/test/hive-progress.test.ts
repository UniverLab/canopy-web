// SPDX-License-Identifier: Apache-2.0
// The download share of the honeycomb: cells fill centre-out, and the lit
// count rises with the fraction and never falls back.
import { describe, expect, it } from "vitest";
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";
import { fillOrder, litCount } from "../src/hive-progress.js";

/** A row of cells: centre sits between cells 3 and 4 of 0..6. */
function row(n: number): Array<CanopyCell | null> {
  return Array.from({ length: n }, (_, i) => ({ x: i, y: 0, w: 1, h: 1, n: [] }));
}

describe("fillOrder", () => {
  it("starts at the cells nearest the centre and walks outwards", () => {
    const order = fillOrder(row(7));
    expect(order[0]).toBe(3);
    expect(order.slice(1, 3).sort()).toEqual([2, 4]);
    // Cells 0 and 6 are equally far out: the index tie-break puts 6 last.
    expect(order[order.length - 1]).toBe(6);
    expect(order.length).toBe(7);
  });

  it("skips empty cells and gives the same order every time", () => {
    const cells = row(5);
    cells[2] = null;
    const first = fillOrder(cells);
    expect(first).not.toContain(2);
    expect(fillOrder(cells)).toEqual(first);
  });

  it("is empty for a comb with no cells", () => {
    expect(fillOrder([])).toEqual([]);
    expect(fillOrder([null, null])).toEqual([]);
  });
});

describe("litCount", () => {
  it("is none at the start and all at the end", () => {
    expect(litCount(0, 40)).toBe(0);
    expect(litCount(1, 40)).toBe(40);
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
