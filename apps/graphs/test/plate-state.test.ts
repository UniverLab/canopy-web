// SPDX-License-Identifier: Apache-2.0
/**
 * The plate's live overlay: `renderPlate` without a state draws exactly
 * the catalogue's own plate (the snapshots in plate.test.ts prove the
 * bytes), and with a state it lights the running unit, badges the passed
 * and failed ones, stops the walking token, and names every marked unit
 * in a `<title>` — nodes and ensemble members alike.
 */
import { describe, expect, it } from "vitest";
import type { GraphDocument } from "../../../packages/plate/document.js";
import { renderPlate } from "../../../packages/plate/render.js";
import { TUI_POLISH_GRAPH } from "./plate-fixture.js";

/** Two agents in a pass chain: the smallest plate with a walking token. */
const CHAIN: GraphDocument = {
  name: "chain",
  nodes: [
    { name: "first", kind: "agent", position: 1, config: {} },
    { name: "second", kind: "agent", position: 2, config: {} },
  ],
  edges: [{ from_node: "first", to_node: "second", condition: "pass" }],
};

/** Three agents in a pass chain: edges run centre to centre, heads on the target border. */
const TRIO: GraphDocument = {
  name: "trio",
  nodes: [
    { name: "first", kind: "agent", position: 1, config: {} },
    { name: "second", kind: "agent", position: 2, config: {} },
    { name: "third", kind: "agent", position: 3, config: {} },
  ],
  edges: [
    { from_node: "first", to_node: "second", condition: "pass" },
    { from_node: "second", to_node: "third", condition: "pass" },
  ],
};

/** The opening tag of the drawn node or member the pattern names. */
function tagOf(svg: string, pattern: RegExp): string {
  return svg.match(pattern)?.[0] ?? "";
}

/** A member's drawn label ("1·codex"), read back from a stateless plate. */
function memberLabel(svg: string, group: string, index: number): string {
  const pattern = new RegExp(
    `<g class="member" data-name="${group}" data-i="${index}"[^>]*>` +
      `[\\s\\S]*?<text class="member-label"[^>]*>([^<]+)</text>`,
  );
  return svg.match(pattern)?.[1] ?? "";
}

describe("renderPlate without a state", () => {
  it("is the catalogue's own drawing, with or without the overlay argument", () => {
    expect(renderPlate(CHAIN, undefined)).toBe(renderPlate(CHAIN));
    expect(renderPlate(TUI_POLISH_GRAPH, undefined)).toBe(renderPlate(TUI_POLISH_GRAPH));
  });

  it("carries no overlay markup at all", () => {
    for (const svg of [renderPlate(CHAIN), renderPlate(TUI_POLISH_GRAPH)]) {
      expect(svg).not.toContain("state-");
      expect(svg).not.toContain("data-state");
      expect(svg).not.toContain("plate-ring-pulse");
    }
  });

  it("walks the token and titles nodes the catalogue way", () => {
    const svg = renderPlate(CHAIN);
    expect(svg).toContain(`<circle class="token"`);
    expect(svg).toContain(`<animateMotion dur="`);
    expect(svg).toContain(`<title>first (agent)</title>`);
  });

  it("runs each trio edge from the source centre to the target centre, its head on the target border", () => {
    const svg = renderPlate(TRIO);
    const centres = new Map(
      [
        ...svg.matchAll(
          /<g class="node shape-[a-z]+" data-name="([^"]+)" data-cx="(-?[\d.]+)" data-cy="(-?[\d.]+)" data-w="(-?[\d.]+)" data-h="(-?[\d.]+)"[^>]*>/g,
        ),
      ].map((match) => [
        match[1] ?? "",
        { x: Number(match[2]), y: Number(match[3]), hw: Number(match[4]) / 2, hh: Number(match[5]) / 2 },
      ] as const),
    );
    const endsOf = (d: string): { start: [number, number]; end: [number, number] } => {
      const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
      return {
        start: [nums[0] ?? Number.NaN, nums[1] ?? Number.NaN],
        end: [nums[nums.length - 2] ?? Number.NaN, nums[nums.length - 1] ?? Number.NaN],
      };
    };
    const mains = [...svg.matchAll(
      /<path class="edge ([a-z]+)" d="([^"]*)" data-from="([^"]+)" data-to="([^"]+)"\/>/g,
    )].map((match) => ({
      cls: match[1] ?? "",
      d: match[2] ?? "",
      from: match[3] ?? "",
      to: match[4] ?? "",
    }));
    const heads = [...svg.matchAll(
      /<path class="edge head ([a-z]+)" d="([^"]*)" marker-end="url\(#([a-z0-9-]+)\)" data-from="([^"]+)" data-to="([^"]+)"\/>/g,
    )].map((match) => ({
      cls: match[1] ?? "",
      d: match[2] ?? "",
      marker: match[3] ?? "",
      from: match[4] ?? "",
      to: match[5] ?? "",
    }));
    expect(mains.map((edge) => `${edge.from}→${edge.to}`).sort()).toEqual([
      "first→second",
      "second→third",
    ]);
    for (const edge of mains) {
      const from = centres.get(edge.from);
      const to = centres.get(edge.to);
      expect(from, `centre ${edge.from}`).toBeDefined();
      expect(to, `centre ${edge.to}`).toBeDefined();
      if (from === undefined || to === undefined) {
        continue;
      }
      const { start, end } = endsOf(edge.d);
      expect(start, `${edge.from}→${edge.to} start`).toEqual([from.x, from.y]);
      expect(end, `${edge.from}→${edge.to} end`).toEqual([to.x, to.y]);
    }
    expect(heads).toHaveLength(mains.length);
    for (const head of heads) {
      const to = centres.get(head.to);
      expect(to, `centre ${head.to}`).toBeDefined();
      if (to === undefined) {
        continue;
      }
      expect(head.marker, `${head.from}→${head.to} marker`).toBe("plate-arrow");
      const { end } = endsOf(head.d);
      const [x, y] = end;
      const onBorder =
        ((x === to.x - to.hw || x === to.x + to.hw) && y >= to.y - to.hh && y <= to.y + to.hh) ||
        ((y === to.y - to.hh || y === to.y + to.hh) && x >= to.x - to.hw && x <= to.x + to.hw);
      expect(onBorder, `${head.from}→${head.to} head at ${x},${y}`).toBe(true);
    }
  });
});
describe("renderPlate with a state", () => {
  it("lights the running node and stops the token on it", () => {
    const svg = renderPlate(CHAIN, {
      nodes: { first: "pass", second: "running" },
      current: "second",
    });
    expect(tagOf(svg, /<g class="node[^"]*" data-name="second"[^>]*>/)).toContain(
      `data-state="running"`,
    );
    expect(svg).toContain(`<title>second — running</title>`);
    expect(svg).toContain(`class="state-ring"`);
    expect(svg).toContain(`plate-ring-pulse`);
    expect(svg).toContain(`prefers-reduced-motion`);
    // The token no longer walks the chain: one static dot, no motion.
    expect(svg).toContain(`<circle class="token" r="1.1"`);
    expect(svg).not.toContain(`<animateMotion`);
  });

  it("reads a current with no entry of its own as running", () => {
    const svg = renderPlate(CHAIN, { nodes: {}, current: "first" });
    expect(tagOf(svg, /<g class="node[^"]*" data-name="first"[^>]*>/)).toContain(
      `data-state="running"`,
    );
    expect(svg).toContain(`<title>first — running</title>`);
    expect(svg).toContain(`class="state-ring"`);
    expect(svg).not.toContain(`<animateMotion`);
  });

  it("badges a passed node with a check", () => {
    const svg = renderPlate(CHAIN, { nodes: { first: "pass" } });
    expect(tagOf(svg, /<g class="node[^"]*" data-name="first"[^>]*>/)).toContain(`state-pass`);
    expect(tagOf(svg, /<g class="node[^"]*" data-name="first"[^>]*>/)).toContain(`data-state="pass"`);
    expect(svg).toContain(`<title>first — passed</title>`);
    expect(svg).toContain(`class="state-badge"`);
    // No ring without a running unit, and the token stays home.
    expect(svg).not.toContain(`class="state-ring"`);
    expect(svg).not.toContain(`<circle class="token"`);
  });

  it("badges a failed node with a cross and a red stroke", () => {
    const svg = renderPlate(CHAIN, { nodes: { second: "fail" } });
    const tag = tagOf(svg, /<g class="node[^"]*" data-name="second"[^>]*>/);
    expect(tag).toContain(`state-fail`);
    expect(tag).toContain(`data-state="fail"`);
    expect(svg).toContain(`<title>second — failed</title>`);
    expect(svg).toContain(`class="state-badge"`);
    expect(svg).toContain(`#ff6b6b`);
  });

  it("keys ensemble members by label or by ensemble#index", () => {
    const plain = renderPlate(TUI_POLISH_GRAPH);
    const label = memberLabel(plain, "proposers", 1);
    expect(label).not.toBe("");
    const svg = renderPlate(TUI_POLISH_GRAPH, {
      nodes: { [label]: "running", "proposers#2": "pass" },
    });
    const first = tagOf(svg, /<g class="member[^"]*" data-name="proposers" data-i="1"[^>]*>/);
    expect(first).toContain(`data-state="running"`);
    expect(svg).toContain(`<title>${label} — running</title>`);
    const second = tagOf(svg, /<g class="member[^"]*" data-name="proposers" data-i="2"[^>]*>/);
    expect(second).toContain(`data-state="pass"`);
    expect(svg).toContain(`class="state-ring"`);
    expect(svg).toContain(`class="state-badge"`);
    // The token stops on the running member instead of walking the chain.
    expect(svg).not.toContain(`<animateMotion`);
    // The glow sits on the running member's own chip, where the token
    // stops — not on the whole ensemble box.
    expect(svg.match(/class="unit-lit"/g) ?? []).toHaveLength(1);
    const twin = tagOf(svg, /<rect class="unit-lit"[^>]*>/);
    expect(twin).toContain(`data-name="${label}"`);
  });

  it("draws one static twin for the running unit and no SMIL or edge-lit", () => {
    const svg = renderPlate(CHAIN, {
      nodes: { first: "pass", second: "running" },
      current: "second",
    });
    expect(svg.match(/class="unit-lit"/g) ?? []).toHaveLength(1);
    expect(svg).toMatch(/<rect class="unit-lit"[^>]*data-lit data-name="second"/);
    expect(tagOf(svg, /<g class="node[^"]*" data-name="second"[^>]*>/)).toContain(`data-current="true"`);
    expect(tagOf(svg, /<g class="node[^"]*" data-name="first"[^>]*>/)).not.toContain(`data-current`);
    expect(svg).not.toContain("edge-lit");
    expect(svg).not.toContain("<animate");
    expect(svg).not.toContain("<animateMotion");
  });

  it("marks the current ensemble member with data-current", () => {
    const plain = renderPlate(TUI_POLISH_GRAPH);
    const label = memberLabel(plain, "proposers", 1);
    const svg = renderPlate(TUI_POLISH_GRAPH, {
      nodes: { [label]: "running" },
      current: label,
    });
    expect(tagOf(svg, /<g class="member[^"]*" data-name="proposers" data-i="1"[^>]*>/)).toContain(
      `data-current="true"`,
    );
    expect(tagOf(svg, /<g class="member[^"]*" data-name="proposers" data-i="2"[^>]*>/)).not.toContain(
      `data-current`,
    );
    expect(plain).not.toContain(`data-current`);
  });

  it("sits the token and glow on a running ensemble group with no edge lit", () => {
    const svg = renderPlate(TUI_POLISH_GRAPH, {
      nodes: { proposers: "running" },
    });
    const groupMatch =
      /<g class="ensemble" data-name="proposers"><rect class="group-box" x="(-?[\d.]+)" y="(-?[\d.]+)" width="(-?[\d.]+)" height="(-?[\d.]+)"/.exec(
        svg,
      );
    expect(groupMatch).not.toBeNull();
    const cx = Math.round((Number(groupMatch?.[1]) + Number(groupMatch?.[3]) / 2) * 100) / 100;
    const cy = Math.round((Number(groupMatch?.[2]) + Number(groupMatch?.[4]) / 2) * 100) / 100;
    expect(svg).toContain(`<circle class="token" r="1.1" cx="${cx}" cy="${cy}"/>`);
    expect(svg.match(/class="unit-lit"/g) ?? []).toHaveLength(1);
    expect(svg).toMatch(/<rect class="unit-lit"[^>]*data-lit data-name="proposers"/);
    expect(svg).not.toContain("edge-lit");
    expect(svg).not.toContain("<animate");
    expect(svg).not.toContain("<animateMotion");
  });

  it("draws no ring and no token for a state that names nothing drawn", () => {
    const svg = renderPlate(CHAIN, { nodes: { nowhere: "running" } });
    expect(svg).not.toContain(`class="state-ring"`);
    expect(svg).not.toContain(`<circle class="token"`);
  });
});
