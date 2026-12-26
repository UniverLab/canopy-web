// SPDX-License-Identifier: Apache-2.0
// The loading hive's seeding: only cells inside the pane are lit, each lit
// group is a cell and one of its visible neighbours (a lone cell always
// dies in the automaton), and reduced motion scatters about 1 cell in 25.
import { describe, expect, it } from "vitest";
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";
import { scatter, seedGroups, visibleCells } from "../src/hive-seed.js";

/** A grid of 20 by 20 unit cells, each touching its four orthogonal neighbours. */
function grid(side: number): Array<CanopyCell | null> {
  const cells: Array<CanopyCell | null> = [];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const n: number[] = [];
      if (x > 0) n.push(y * side + x - 1);
      if (x < side - 1) n.push(y * side + x + 1);
      if (y > 0) n.push((y - 1) * side + x);
      if (y < side - 1) n.push((y + 1) * side + x);
      cells.push({ x, y, w: 1, h: 1, n });
    }
  }
  return cells;
}

/** A seeded pseudo-random source, so the tests are repeatable. */
function lcg(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

const SIDE = 20;
// Map unit (x,y) lands at pane px (x * 10, y * 10): the pane shows the top-left 10 by 10 cells.
const toPane = (x: number, y: number) => ({ x: x * 10, y: y * 10 });

describe("visibleCells", () => {
  it("keeps only cells whose centre lies inside the pane", () => {
    const cells = grid(SIDE);
    const visible = visibleCells(cells, 100, 100, toPane);
    expect(visible.length).toBeGreaterThan(0);
    for (const k of visible) {
      const cell = cells[k];
      expect(cell).toBeTruthy();
      expect((cell?.x ?? 0) + 0.5).toBeLessThanOrEqual(10);
      expect((cell?.y ?? 0) + 0.5).toBeLessThanOrEqual(10);
    }
    expect(visible).not.toContain(SIDE * SIDE - 1);
  });

  it("returns nothing for an empty pane", () => {
    expect(visibleCells(grid(SIDE), 0, 0, toPane)).toEqual([]);
  });
});

describe("seedGroups", () => {
  it("makes at least 12 groups, each an adjacent pair of visible cells", () => {
    const cells = grid(SIDE);
    const visible = visibleCells(cells, 150, 150, toPane);
    const groups = seedGroups(cells, visible, 12, lcg(7));
    expect(groups.length).toBeGreaterThanOrEqual(12);
    const inView = new Set(visible);
    const used = new Set<number>();
    for (const [a, b] of groups) {
      expect(inView.has(a)).toBe(true);
      expect(inView.has(b)).toBe(true);
      expect(cells[a]?.n).toContain(b);
      expect(used.has(a) || used.has(b)).toBe(false);
      used.add(a);
      used.add(b);
    }
  });

  it("never lights a cell outside the pane", () => {
    const cells = grid(SIDE);
    const visible = visibleCells(cells, 60, 60, toPane);
    for (const [a, b] of seedGroups(cells, visible, 20, lcg(3))) {
      expect(visible).toContain(a);
      expect(visible).toContain(b);
    }
  });
});

describe("scatter", () => {
  it("lights about one visible cell in 25, at a level between 0.15 and 0.4", () => {
    const visible = Array.from({ length: 5000 }, (_, i) => i);
    const hits = scatter(visible, lcg(11));
    const ratio = hits.length / visible.length;
    expect(ratio).toBeGreaterThan(0.03);
    expect(ratio).toBeLessThan(0.05);
    for (const [, level] of hits) {
      expect(level).toBeGreaterThanOrEqual(0.15);
      expect(level).toBeLessThanOrEqual(0.4);
    }
  });
});
