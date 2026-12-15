// SPDX-License-Identifier: Apache-2.0
/**
 * Every shipped pattern figure lays out and renders cleanly: `layoutPlate`
 * returns a layout, no two units share a bounding box, every edge endpoint
 * sits on or inside its unit, and `renderPlate` draws one element per node
 * and per edge. A figure that fails is fixed in `apps/graphs/patterns/`,
 * never here.
 */
import { describe, expect, it } from "vitest";
import adversarialReview from "../patterns/adversarial-review.figure.json" with { type: "json" };
import crossPlatformCheck from "../patterns/cross-platform-check.figure.json" with { type: "json" };
import deterministicCommit from "../patterns/deterministic-commit.figure.json" with { type: "json" };
import deterministicGates from "../patterns/deterministic-gates.figure.json" with { type: "json" };
import eventIntake from "../patterns/event-intake.figure.json" with { type: "json" };
import parallelProposers from "../patterns/parallel-proposers.figure.json" with { type: "json" };
import resilientMembers from "../patterns/resilient-members.figure.json" with { type: "json" };
import reviewPanel from "../patterns/review-panel.figure.json" with { type: "json" };
import reviewerFixes from "../patterns/reviewer-fixes.figure.json" with { type: "json" };
import taskRouter from "../patterns/task-router.figure.json" with { type: "json" };
import { BUNDLED_PATTERNS } from "../src/patterns-data.generated.js";
import type { GraphDocument } from "../../../packages/plate/document.js";
import { layoutPlate, type PlateLayout } from "../../../packages/plate/layout.js";
import { renderPlate } from "../../../packages/plate/render.js";
import { nodeBox } from "../../../packages/plate/vocabulary.js";

const FIGURES: Array<[string, GraphDocument]> = [
  ["adversarial-review", adversarialReview as unknown as GraphDocument],
  ["cross-platform-check", crossPlatformCheck as unknown as GraphDocument],
  ["deterministic-commit", deterministicCommit as unknown as GraphDocument],
  ["deterministic-gates", deterministicGates as unknown as GraphDocument],
  ["event-intake", eventIntake as unknown as GraphDocument],
  ["parallel-proposers", parallelProposers as unknown as GraphDocument],
  ["resilient-members", resilientMembers as unknown as GraphDocument],
  ["review-panel", reviewPanel as unknown as GraphDocument],
  ["reviewer-fixes", reviewerFixes as unknown as GraphDocument],
  ["task-router", taskRouter as unknown as GraphDocument],
];

interface UnitBox {
  name: string;
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

/** Every drawn unit by name: nodes by their shape box, groups by their outline. */
function unitBoxes(layout: PlateLayout): UnitBox[] {
  const boxes: UnitBox[] = layout.nodes.map((node) => {
    const { hw, hh } = nodeBox(node);
    return { name: node.name, cx: node.x, cy: node.y, hw, hh };
  });
  for (const group of layout.groups) {
    boxes.push({ name: group.name, cx: group.x, cy: group.y, hw: group.w / 2, hh: group.h / 2 });
  }
  return boxes;
}

function overlaps(a: UnitBox, b: UnitBox): boolean {
  return Math.abs(a.cx - b.cx) < a.hw + b.hw && Math.abs(a.cy - b.cy) < a.hh + b.hh;
}

/** The first (or last) absolute endpoint of a path string. */
function pathStart(d: string): [number, number] {
  const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  return [nums[0] ?? Number.NaN, nums[1] ?? Number.NaN];
}

function pathEnd(d: string): [number, number] {
  const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  return [nums[nums.length - 2] ?? Number.NaN, nums[nums.length - 1] ?? Number.NaN];
}

/** Escape a document name before embedding it in an element-count pattern. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** How many times a drawn-element pattern occurs in an svg string. */
function elementCount(svg: string, pattern: RegExp): number {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  return [...svg.matchAll(global)].length;
}

/** Rounding prints two decimals, so a tip exactly on the border may sit a hair outside it. */
const BORDER_EPS = 0.05;

function onOrInside(box: UnitBox, point: [number, number]): boolean {
  return (
    point[0] >= box.cx - box.hw - BORDER_EPS &&
    point[0] <= box.cx + box.hw + BORDER_EPS &&
    point[1] >= box.cy - box.hh - BORDER_EPS &&
    point[1] <= box.cy + box.hh + BORDER_EPS
  );
}

describe("pattern figures", () => {
  it("covers every bundled figure", () => {
    const covered = new Set(FIGURES.map(([name]) => `${name}.figure.json`));
    for (const pattern of BUNDLED_PATTERNS) {
      expect(covered.has(pattern.figureName), pattern.figureName).toBe(true);
    }
  });

  for (const [name, document] of FIGURES) {
    it(`${name}: layoutPlate returns a layout`, () => {
      expect(layoutPlate(document)).not.toBeNull();
    });

    it(`${name}: no node or group overlaps another`, () => {
      const layout = layoutPlate(document);
      expect(layout).not.toBeNull();
      if (layout === null) {
        return;
      }
      const boxes = unitBoxes(layout);
      expect(boxes.length).toBeGreaterThan(0);
      for (let a = 0; a < boxes.length; a += 1) {
        for (let b = a + 1; b < boxes.length; b += 1) {
          const first = boxes[a] as UnitBox;
          const second = boxes[b] as UnitBox;
          expect(overlaps(first, second), `${first.name} vs ${second.name}`).toBe(false);
        }
      }
    });

    it(`${name}: every edge endpoint lies on or inside its unit`, () => {
      const layout = layoutPlate(document);
      expect(layout).not.toBeNull();
      if (layout === null) {
        return;
      }
      const boxes = new Map(unitBoxes(layout).map((box) => [box.name, box]));
      for (const edge of layout.edges) {
        const from = boxes.get(edge.from);
        const to = boxes.get(edge.to);
        expect(from, `from ${edge.from}`).toBeDefined();
        expect(to, `to ${edge.to}`).toBeDefined();
        if (from === undefined || to === undefined) {
          continue;
        }
        expect(onOrInside(from, pathStart(edge.d)), `${edge.from} start`).toBe(true);
        expect(onOrInside(to, pathEnd(edge.head ?? edge.d)), `${edge.to} tip`).toBe(true);
      }
    });

    it(`${name}: the svg holds one element per node and per edge`, () => {
      const assertOneEach = (svg: string): void => {
        expect(svg.length).toBeGreaterThan(0);
        for (const node of document.nodes) {
          expect(
            elementCount(svg, new RegExp(`<g class="node [^"]*" data-name="${escapeRegExp(node.name)}"`)),
            node.name,
          ).toBe(1);
        }
        for (const ensemble of document.ensembles ?? []) {
          expect(
            elementCount(svg, new RegExp(`<g class="ensemble" data-name="${escapeRegExp(ensemble.name)}"`)),
            ensemble.name,
          ).toBe(1);
        }
        for (const edge of document.edges) {
          expect(
            elementCount(
              svg,
              new RegExp(
                `<path class="edge (?!head )[^"]*"[^>]*data-from="${escapeRegExp(edge.from_node)}" data-to="${escapeRegExp(edge.to_node)}"`,
              ),
            ),
            `${edge.from_node}→${edge.to_node}`,
          ).toBe(1);
        }
      };
      assertOneEach(renderPlate(document));
      const firstNode = document.nodes[0]?.name;
      if (firstNode !== undefined) {
        assertOneEach(renderPlate(document, { nodes: { [firstNode]: "running" }, current: firstNode }));
      }
    });
  }
});
