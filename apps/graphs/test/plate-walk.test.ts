// SPDX-License-Identifier: Apache-2.0
/**
 * The plate's walk generator: every fail edge the walk rides comes from
 * the injected draws, never from chance in the test — the pure happy
 * path, one draw taking its fail edge, three fails then the run home, a
 * node without a fail edge never taking one, and an ensemble's
 * `on_fail_to` counting as its fail edge. Then the returnable-fail rule:
 * the predicate's own cases, a terminal verdict never ridden even when
 * every draw dips, and 500 seeded walks over each official graph reaching
 * the end. Plus the seeded PRNG's replay and the lit twin the renderer
 * leaves behind for the legs a walk rode — string assertions on the svg,
 * no DOM.
 */
import { describe, expect, it } from "vitest";
import { parseDocument, type GraphDocument } from "../../../packages/plate/document.js";
import { renderPlate } from "../../../packages/plate/render.js";
import {
  canReturnToFlow,
  generateWalk,
  mulberry32,
  walkUnits,
  type WalkStep,
} from "../../../packages/plate/walk.js";
import adversarialDeveloper from "./fixtures/graphs/adversarial-developer/graph.json" with { type: "json" };
import canopyBuilder from "./fixtures/graphs/canopy-builder/graph.json" with { type: "json" };

/** The loop fixture: a gate that may fail back to fix, then gets through. */
const LOOP: GraphDocument = {
  name: "walk-loop",
  nodes: [
    { name: "start", kind: "check", position: 1, config: {} },
    { name: "gate", kind: "gate", position: 2, config: {} },
    { name: "fix", kind: "agent", position: 3, config: {} },
    { name: "done", kind: "check", position: 4, config: {} },
  ],
  edges: [
    { from_node: "start", to_node: "gate", condition: "pass" },
    { from_node: "gate", to_node: "fix", condition: "fail" },
    { from_node: "gate", to_node: "done", condition: "pass" },
    { from_node: "fix", to_node: "gate", condition: "pass" },
  ],
};

/** A figure whose ensemble carries the only fail edge, out of its box. */
const PANEL: GraphDocument = {
  name: "walk-panel",
  nodes: [
    { name: "start", kind: "check", position: 1, config: {} },
    { name: "repair", kind: "agent", position: 2, config: {} },
    { name: "done", kind: "check", position: 3, config: {} },
  ],
  edges: [{ from_node: "repair", to_node: "done", condition: "pass" }],
  ensembles: [
    {
      name: "panel",
      members: [{}, {}],
      entry_from_node: "start",
      entry_condition: "pass",
      on_pass_to: "done",
      on_fail_to: "repair",
    },
  ],
};

/** A gate with two fail edges: the second draw picks which one the walk rides. */
const FORK: GraphDocument = {
  name: "walk-fork",
  nodes: [
    { name: "start", kind: "check", position: 1, config: {} },
    { name: "gate", kind: "gate", position: 2, config: {} },
    { name: "left", kind: "agent", position: 3, config: {} },
    { name: "right", kind: "agent", position: 4, config: {} },
    { name: "done", kind: "check", position: 5, config: {} },
  ],
  edges: [
    { from_node: "start", to_node: "gate", condition: "pass" },
    { from_node: "gate", to_node: "left", condition: "fail" },
    { from_node: "gate", to_node: "right", condition: "fail" },
    { from_node: "gate", to_node: "done", condition: "pass" },
    { from_node: "left", to_node: "done", condition: "pass" },
    { from_node: "right", to_node: "done", condition: "pass" },
  ],
};

/** A gate whose only fail edge lands on a terminal verdict: never ridden. */
const TERMINAL: GraphDocument = {
  name: "walk-terminal",
  nodes: [
    { name: "start", kind: "check", position: 1, config: {} },
    { name: "gate", kind: "gate", position: 2, config: {} },
    { name: "verdict", kind: "check", position: 3, config: {} },
    { name: "done", kind: "check", position: 4, config: {} },
  ],
  edges: [
    { from_node: "start", to_node: "gate", condition: "pass" },
    { from_node: "gate", to_node: "verdict", condition: "fail" },
    { from_node: "gate", to_node: "done", condition: "pass" },
  ],
};

/** Walk one fixture with injected draws; the sequence repeats when spent. */
function walkWith(draws: number[], document: GraphDocument = LOOP): WalkStep[] {
  const parsed = parseDocument(document);
  if (parsed === null) {
    throw new Error("the fixture must parse");
  }
  let used = 0;
  return generateWalk(parsed, "start", walkUnits(parsed), () => {
    const draw = draws[used] ?? draws[draws.length - 1] ?? 1;
    used += 1;
    return draw;
  });
}

/** The walk as "from→to" words, with the fail legs marked. */
function words(steps: WalkStep[]): string[] {
  return steps.map((step) => `${step.from}→${step.to}${step.fail === true ? " (fail)" : ""}`);
}

describe("the walk generator", () => {
  it("takes the pure happy path when every draw stays at or above 0.2", () => {
    const steps = walkWith([0.2, 1, 0.9, 0.5]);
    expect(words(steps)).toEqual(["start→gate", "gate→done"]);
    expect(steps.every((step) => step.fail === false)).toBe(true);
  });

  it("takes the fail edge when the draw at a fail-carrying node dips below 0.2", () => {
    // start consumes no draw — it carries no fail edge — and gate's own
    // draw dips below the chance, so the very next step rides the fail.
    const steps = walkWith([0.1, 1]);
    expect(words(steps)).toEqual([
      "start→gate",
      "gate→fix (fail)",
      "fix→gate",
      "gate→done",
    ]);
    expect(steps[1]).toEqual({ from: "gate", to: "fix", fail: true });
  });

  it("rides exactly three fails when every draw dips, then runs home", () => {
    const steps = walkWith([0]);
    expect(steps.filter((step) => step.fail === true)).toHaveLength(3);
    expect(words(steps)).toEqual([
      "start→gate",
      "gate→fix (fail)",
      "fix→gate",
      "gate→fix (fail)",
      "fix→gate",
      "gate→fix (fail)",
      "fix→gate",
      "gate→done",
    ]);
    // Past the loop, at the dead end: the walk always reaches the end.
    expect(steps[steps.length - 1]?.to).toBe("done");
  });

  it("never takes a fail edge from a node that has none", () => {
    const steps = walkWith([0]);
    const froms = steps.filter((step) => step.fail === true).map((step) => step.from);
    expect(froms).toEqual(["gate", "gate", "gate"]);
  });

  it("counts an ensemble's on_fail_to exit as the ensemble's fail edge", () => {
    // The walker enters the box in one pass step, and the box's own draw
    // below the chance rides its on_fail_to exit like a node's fail edge.
    expect(words(walkWith([0], PANEL))).toEqual([
      "start→panel",
      "panel→repair (fail)",
      "repair→done",
    ]);
    expect(words(walkWith([0.5], PANEL))).toEqual(["start→panel", "panel→done"]);
  });

  it("picks uniformly among several fail edges with a second draw", () => {
    // The first draw dips below the chance, so the walk fails; the second
    // draw indexes the two fail edges — 0.0 rides the first, 0.6 the second.
    expect(words(walkWith([0.1, 0.0], FORK))).toEqual([
      "start→gate",
      "gate→left (fail)",
      "left→done",
    ]);
    expect(words(walkWith([0.1, 0.6], FORK))).toEqual([
      "start→gate",
      "gate→right (fail)",
      "right→done",
    ]);
  });

  it("never rides a fail edge into a terminal unit, even when every draw dips", () => {
    // The gate's only fail edge lands on the verdict, which has no way
    // back — so the walk stays on the happy path with no detour at all.
    const steps = walkWith([0], TERMINAL);
    expect(words(steps)).toEqual(["start→gate", "gate→done"]);
    expect(steps.some((step) => step.fail)).toBe(false);
  });

  it("walks the same fail edges from one seeded generator", () => {
    const svg = renderPlate(LOOP, undefined, mulberry32(7));
    const duration = (source: string): string | undefined =>
      /<animateMotion[^>]*dur="([^"]+)"/.exec(source)?.[1];
    expect(duration(svg)).toBe("5.4s");
    expect(/values="([^"]+)"/.exec(svg)?.[1]).toBeDefined();
  });

  it("replays the same walk from the same seed, in [0, 1)", () => {
    const parsed = parseDocument(LOOP);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      return;
    }
    const units = walkUnits(parsed);
    const a = generateWalk(parsed, "start", units, mulberry32(1234));
    const b = generateWalk(parsed, "start", units, mulberry32(1234));
    expect(a).toEqual(b);
    const draws = Array.from({ length: 5 }, mulberry32(7));
    for (const draw of draws) {
      expect(draw).toBeGreaterThanOrEqual(0);
      expect(draw).toBeLessThan(1);
    }
    expect(draws[0]).toBe(mulberry32(7)());
  });
});

describe("the lit edges and units", () => {
  interface Box {
    name: string;
    x: number;
    y: number;
    hw: number;
    hh: number;
  }

  interface AnimatedLit {
    kind: "unit" | "edge";
    key: string;
    cls?: string;
    d?: string;
    from?: string;
    to?: string;
    keyTimes: number[];
    values: string[];
  }

  type Seg =
    | { kind: "L"; p0: [number, number]; p1: [number, number]; len: number }
    | { kind: "Q"; p0: [number, number]; p1: [number, number]; p2: [number, number]; len: number };

  const GL5_R1 = Math.sqrt(5 - 2 * Math.sqrt(10 / 7)) / 3;
  const GL5_R2 = Math.sqrt(5 + 2 * Math.sqrt(10 / 7)) / 3;
  const GL5: ReadonlyArray<readonly [number, number]> = [
    [0, 128 / 225],
    [-GL5_R1, (322 + 13 * Math.sqrt(70)) / 900],
    [GL5_R1, (322 + 13 * Math.sqrt(70)) / 900],
    [-GL5_R2, (322 - 13 * Math.sqrt(70)) / 900],
    [GL5_R2, (322 - 13 * Math.sqrt(70)) / 900],
  ];

  function evalQuad(
    p0: [number, number],
    p1: [number, number],
    p2: [number, number],
    t: number,
  ): [number, number] {
    const u = 1 - t;
    return [
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ];
  }

  function quadLen(
    p0: [number, number],
    p1: [number, number],
    p2: [number, number],
    a = 0,
    b = 1,
  ): number {
    if (b <= a) {
      return 0;
    }
    const half = (b - a) / 2;
    const mid = (a + b) / 2;
    let sum = 0;
    for (const [x, w] of GL5) {
      const t = mid + half * x;
      const u = 1 - t;
      const dx = 2 * (u * (p1[0] - p0[0]) + t * (p2[0] - p1[0]));
      const dy = 2 * (u * (p1[1] - p0[1]) + t * (p2[1] - p1[1]));
      sum += w * Math.hypot(dx, dy);
    }
    return half * sum;
  }

  function parseSegs(d: string): Seg[] {
    const segs: Seg[] = [];
    let cursor: [number, number] = [0, 0];
    for (const part of d.matchAll(/([MLHVQ])([^MLHVQ]*)/g)) {
      const cmd = part[1];
      const nums = (part[2] ?? "").match(/-?[\d.]+/g)?.map(Number) ?? [];
      if (cmd === "M") {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const next: [number, number] = [nums[i] ?? 0, nums[i + 1] ?? 0];
          if (i > 0) {
            segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next[0] - cursor[0], next[1] - cursor[1]) });
          }
          cursor = next;
        }
      } else if (cmd === "L") {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const next: [number, number] = [nums[i] ?? 0, nums[i + 1] ?? 0];
          segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next[0] - cursor[0], next[1] - cursor[1]) });
          cursor = next;
        }
      } else if (cmd === "H") {
        for (const x of nums) {
          const next: [number, number] = [x, cursor[1]];
          segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next[0] - cursor[0], next[1] - cursor[1]) });
          cursor = next;
        }
      } else if (cmd === "V") {
        for (const y of nums) {
          const next: [number, number] = [cursor[0], y];
          segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next[0] - cursor[0], next[1] - cursor[1]) });
          cursor = next;
        }
      } else if (cmd === "Q") {
        for (let i = 0; i + 3 < nums.length; i += 4) {
          const p1: [number, number] = [nums[i] ?? 0, nums[i + 1] ?? 0];
          const p2: [number, number] = [nums[i + 2] ?? 0, nums[i + 3] ?? 0];
          segs.push({ kind: "Q", p0: cursor, p1, p2, len: quadLen(cursor, p1, p2) });
          cursor = p2;
        }
      }
    }
    return segs;
  }

  function pointAtFraction(segs: Seg[], t: number): [number, number] {
    const total = segs.reduce((sum, seg) => sum + seg.len, 0);
    let target = Math.max(0, Math.min(1, t)) * total;
    for (const seg of segs) {
      if (target <= seg.len || seg === segs[segs.length - 1]) {
        if (seg.len === 0) {
          return seg.kind === "L" ? seg.p1 : seg.p2;
        }
        if (seg.kind === "L") {
          const u = Math.max(0, Math.min(1, target / seg.len));
          return [seg.p0[0] + u * (seg.p1[0] - seg.p0[0]), seg.p0[1] + u * (seg.p1[1] - seg.p0[1])];
        }
        let lo = 0;
        let hi = 1;
        for (let i = 0; i < 40; i += 1) {
          const mid = (lo + hi) / 2;
          if (quadLen(seg.p0, seg.p1, seg.p2, 0, mid) < target) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        return evalQuad(seg.p0, seg.p1, seg.p2, (lo + hi) / 2);
      }
      target -= seg.len;
    }
    return [0, 0];
  }

  function distToPath(segs: Seg[], pt: [number, number]): number {
    let best = Number.POSITIVE_INFINITY;
    for (const seg of segs) {
      if (seg.kind === "L") {
        const dx = seg.p1[0] - seg.p0[0];
        const dy = seg.p1[1] - seg.p0[1];
        const len2 = dx * dx + dy * dy;
        const u =
          len2 === 0
            ? 0
            : Math.max(0, Math.min(1, ((pt[0] - seg.p0[0]) * dx + (pt[1] - seg.p0[1]) * dy) / len2));
        best = Math.min(best, Math.hypot(pt[0] - (seg.p0[0] + u * dx), pt[1] - (seg.p0[1] + u * dy)));
      } else {
        for (let step = 0; step <= 24; step += 1) {
          const q = evalQuad(seg.p0, seg.p1, seg.p2, step / 24);
          best = Math.min(best, Math.hypot(pt[0] - q[0], pt[1] - q[1]));
        }
      }
    }
    return best;
  }

  function parseBoxes(svg: string): Map<string, Box> {
    const boxes = new Map<string, Box>();
    for (const match of svg.matchAll(
      /<g class="node shape-([a-z]+)" data-name="([^"]+)" data-cx="(-?[\d.]+)" data-cy="(-?[\d.]+)" data-w="(-?[\d.]+)" data-h="(-?[\d.]+)"/g,
    )) {
      const rot = match[1] === "gate";
      const w = Number(match[5]);
      const h = Number(match[6]);
      boxes.set(match[2] ?? "", {
        name: match[2] ?? "",
        x: Number(match[3]),
        y: Number(match[4]),
        hw: (rot ? w * Math.SQRT2 : w) / 2,
        hh: (rot ? h * Math.SQRT2 : h) / 2,
      });
    }
    for (const match of svg.matchAll(
      /<g class="ensemble" data-name="([^"]+)"><rect class="group-box" x="(-?[\d.]+)" y="(-?[\d.]+)" width="(-?[\d.]+)" height="(-?[\d.]+)"/g,
    )) {
      const w = Number(match[4]);
      const h = Number(match[5]);
      boxes.set(match[1] ?? "", {
        name: match[1] ?? "",
        x: Number(match[2]) + w / 2,
        y: Number(match[3]) + h / 2,
        hw: w / 2,
        hh: h / 2,
      });
    }
    return boxes;
  }

  function parseAnimatedLits(svg: string): AnimatedLit[] {
    const items: AnimatedLit[] = [];
    for (const match of svg.matchAll(
      /<rect class="unit-lit"[^>]*data-name="([^"]+)"[^>]*><animate attributeName="opacity" calcMode="discrete" values="([^"]+)" keyTimes="([^"]+)"[^>]*\/><\/rect>/g,
    )) {
      items.push({
        kind: "unit",
        key: match[1] ?? "",
        keyTimes: (match[3] ?? "").split(";").map(Number),
        values: (match[2] ?? "").split(";"),
      });
    }
    for (const match of svg.matchAll(
      /<path class="edge-lit ([a-z]+)" d="([^"]+)" data-from="([^"]+)" data-to="([^"]+)" data-lit><animate attributeName="opacity" calcMode="discrete" values="([^"]+)" keyTimes="([^"]+)"[^>]*\/><\/path>/g,
    )) {
      items.push({
        kind: "edge",
        cls: match[1] ?? "",
        d: match[2] ?? "",
        from: match[3] ?? "",
        to: match[4] ?? "",
        key: `${match[1]}:${match[3]}→${match[4]}`,
        keyTimes: (match[6] ?? "").split(";").map(Number),
        values: (match[5] ?? "").split(";"),
      });
    }
    return items;
  }

  function isLitAt(item: AnimatedLit, t: number): boolean {
    let active = "0";
    for (let i = 0; i < item.keyTimes.length; i += 1) {
      if ((item.keyTimes[i] ?? 0) <= t) {
        active = item.values[i] ?? "0";
      } else {
        break;
      }
    }
    return active === "1";
  }

  function inBox(pt: [number, number], box: Box, pad = 0): boolean {
    return (
      pt[0] >= box.x - box.hw - pad &&
      pt[0] <= box.x + box.hw + pad &&
      pt[1] >= box.y - box.hh - pad &&
      pt[1] <= box.y + box.hh + pad
    );
  }

  function assertWalkSynced(svg: string): void {
    const boxes = parseBoxes(svg);
    const items = parseAnimatedLits(svg);
    const walkD = /<animateMotion[^>]*path="([^"]+)"/.exec(svg)?.[1] ?? "";
    expect(walkD).not.toBe("");
    const walkSegs = parseSegs(walkD);
    expect(items.length).toBeGreaterThan(0);

    const boundaries = new Set<number>();
    for (const item of items) {
      expect(item.keyTimes[0]).toBe(0);
      expect(item.keyTimes[item.keyTimes.length - 1]).toBe(1);
      expect(item.values).toHaveLength(item.keyTimes.length);
      expect(item.values[item.values.length - 1]).toBe("0");
      for (let i = 1; i < item.keyTimes.length; i += 1) {
        expect(item.keyTimes[i]).toBeGreaterThan(item.keyTimes[i - 1] ?? 0);
      }
      for (const kt of item.keyTimes) {
        boundaries.add(kt);
      }
    }

    const sorted = [...boundaries].sort((a, b) => a - b);
    for (const t of sorted) {
      const lit = items.filter((item) => isLitAt(item, t));
      expect(lit.length, `at keyTime ${t}`).toBeLessThanOrEqual(1);
      if (t < 1) {
        expect(lit.length, `at keyTime ${t}`).toBe(1);
      }
      const active = lit[0];
      if (active === undefined) {
        continue;
      }
      const dot = pointAtFraction(walkSegs, t);
      if (active.kind === "unit") {
        const box = boxes.get(active.key);
        expect(box, `box ${active.key}`).toBeDefined();
        if (box !== undefined) {
          expect(inBox(dot, box, 0.02), `dot ${dot} inside ${active.key} at ${t}`).toBe(true);
        }
      } else {
        const edgeSegs = parseSegs(active.d ?? "");
        expect(distToPath(edgeSegs, dot), `dot ${dot} on ${active.key} at ${t}`).toBeLessThanOrEqual(0.02);
        const fromBox = boxes.get(active.from ?? "");
        const toBox = boxes.get(active.to ?? "");
        if (fromBox !== undefined) {
          expect(inBox(dot, fromBox, -0.02), `dot ${dot} outside ${active.from} at ${t}`).toBe(false);
        }
        if (toBox !== undefined) {
          expect(inBox(dot, toBox, -0.02), `dot ${dot} outside ${active.to} at ${t}`).toBe(false);
        }
      }
    }

    for (let i = 0; i + 1 < sorted.length; i += 1) {
      const mid = ((sorted[i] ?? 0) + (sorted[i + 1] ?? 0)) / 2;
      const lit = items.filter((item) => isLitAt(item, mid));
      expect(lit, `at mid ${mid}`).toHaveLength(1);
      const active = lit[0];
      if (active === undefined) {
        continue;
      }
      const dot = pointAtFraction(walkSegs, mid);
      if (active.kind === "unit") {
        const box = boxes.get(active.key);
        expect(box).toBeDefined();
        if (box !== undefined) {
          expect(inBox(dot, box, 0.01), `dot ${dot} inside ${active.key} at ${mid}`).toBe(true);
        }
      } else {
        const edgeSegs = parseSegs(active.d ?? "");
        expect(distToPath(edgeSegs, dot), `dot ${dot} on ${active.key} at ${mid}`).toBeLessThanOrEqual(0.02);
        const fromBox = boxes.get(active.from ?? "");
        const toBox = boxes.get(active.to ?? "");
        if (fromBox !== undefined) {
          expect(inBox(dot, fromBox, -0.01), `dot ${dot} outside ${active.from} at ${mid}`).toBe(false);
        }
        if (toBox !== undefined) {
          expect(inBox(dot, toBox, -0.01), `dot ${dot} outside ${active.to} at ${mid}`).toBe(false);
        }
      }
    }
  }

  it("lights pass and fail edges with border-derived keyTimes, hiding under reduced motion", () => {
    const svg = renderPlate(LOOP, undefined, () => 0);
    expect(svg).toContain(`<path class="edge-lit fail" `);
    expect(svg).toContain(`<path class="edge-lit pass" `);
    expect(svg).toContain(` data-lit>`);
    expect(svg).toContain(`<animate attributeName="opacity" calcMode="discrete"`);
    expect(svg).toContain(`dur="7.2s" repeatCount="indefinite"`);
    expect(svg).toContain(`.plate-svg .edge-lit{fill:none;stroke:var(--canopy,#00a9a0);stroke-width:.8}`);
    expect(svg).toContain(`.plate-svg .edge-lit.fail{stroke:#ff6b6b;stroke-dasharray:1.4 1.1}`);
    expect(svg).toContain(`@media (prefers-reduced-motion:reduce){.plate-svg .edge-lit{display:none}}`);
    expect(svg).toContain(`@media (prefers-reduced-motion:reduce){.plate-svg .unit-lit{display:none}}`);
    // The gate's fail edge rode on legs 1, 3 and 5: three lit windows ending with 0 at keyTime 1.
    const failValues = /<path class="edge-lit fail"[\s\S]*?values="([^"]+)"/.exec(svg)?.[1] ?? "";
    expect(failValues.split(";")).toEqual(["0", "1", "0", "1", "0", "1", "0", "0"]);
    const failKeyTimes = /<path class="edge-lit fail"[\s\S]*?keyTimes="([^"]+)"/.exec(svg)?.[1] ?? "";
    const kts = failKeyTimes.split(";").map(Number);
    expect(kts[0]).toBe(0);
    expect(kts[kts.length - 1]).toBe(1);
    for (let i = 1; i < kts.length; i += 1) {
      expect(kts[i]).toBeGreaterThan(kts[i - 1] ?? 0);
    }
  });

  it("lights happy-path pass edges without a lit fail edge", () => {
    const svg = renderPlate(LOOP);
    expect(svg).not.toContain(`<path class="edge-lit fail"`);
    expect(svg).toContain(`<path class="edge-lit pass"`);
    expect(svg).toContain(`<g class="lits">`);
  });

  it("syncs every unit-lit and edge-lit keyTime boundary to the dot on a four-node walk", () => {
    const svg = renderPlate(LOOP, undefined, () => 0);
    expect(svg.match(/class="unit-lit"/g) ?? []).toHaveLength(4);
    assertWalkSynced(svg);
  });

  it("syncs ensemble group and edge lighting to the dot on PANEL", () => {
    const failSvg = renderPlate(PANEL, undefined, () => 0);
    expect(failSvg).toContain(`data-name="panel"`);
    expect(failSvg).toContain(`<path class="edge-lit fail" d="`);
    assertWalkSynced(failSvg);

    const passSvg = renderPlate(PANEL);
    expect(passSvg).toContain(`data-name="panel"`);
    expect(passSvg).not.toContain(`<path class="edge-lit fail"`);
    assertWalkSynced(passSvg);
  });

  it("draws no twin or lit edge for a plate with no walk", () => {
    const single: GraphDocument = {
      name: "single",
      nodes: [{ name: "only", kind: "agent", position: 1, config: {} }],
      edges: [],
    };
    const svg = renderPlate(single);
    expect(svg).not.toContain("unit-lit");
    expect(svg).not.toContain("edge-lit");
    expect(svg).not.toContain(`<g class="lits">`);
  });
});

describe("the can-return predicate", () => {
  const pass = new Map([
    ["entry", "gate"],
    ["gate", "done"],
    ["fix", "gate"],
    ["trapA", "trapB"],
    ["trapB", "trapA"],
  ]);
  const flow = new Set(["entry", "gate", "done"]);

  it("accepts a destination already on the flow", () => {
    expect(canReturnToFlow(pass, flow, "done")).toBe(true);
  });

  it("accepts a destination whose pass chain rejoins the flow", () => {
    expect(canReturnToFlow(pass, flow, "fix")).toBe(true);
  });

  it("rejects a terminal destination with no pass edge out", () => {
    expect(canReturnToFlow(pass, flow, "verdict")).toBe(false);
  });

  it("rejects a cycle that never rejoins the flow", () => {
    expect(canReturnToFlow(pass, flow, "trapA")).toBe(false);
    expect(canReturnToFlow(pass, flow, "trapB")).toBe(false);
  });
});

describe("the seeded walks over the official graphs", () => {
  /** Walk one document from Start on seeds 0–499; count the ends reached. */
  function completed(document: unknown, end: string): { reached: number; failLegs: number } {
    const parsed = parseDocument(document);
    if (parsed === null) {
      throw new Error("the fixture must parse");
    }
    const units = walkUnits(parsed);
    let reached = 0;
    let failLegs = 0;
    for (let seed = 0; seed < 500; seed += 1) {
      const steps = generateWalk(parsed, "Start", units, mulberry32(seed));
      if (steps.at(-1)?.to === end) {
        reached += 1;
      }
      failLegs += steps.filter((step) => step.fail).length;
      expect(steps.some((step) => step.to === "Human verdict")).toBe(false);
    }
    return { reached, failLegs };
  }

  it("walks canopy-builder home on all 500 seeds, riding loops but never the verdict", () => {
    const builder = completed(canopyBuilder, "Relock repo");
    expect(builder.reached).toBe(500);
    expect(builder.failLegs).toBeGreaterThan(0);
  });

  it("still rides fail loops on adversarial-developer on all 500 seeds", () => {
    const adversarial = completed(adversarialDeveloper, "Commit");
    expect(adversarial.reached).toBe(500);
    expect(adversarial.failLegs).toBeGreaterThan(0);
  });
});
