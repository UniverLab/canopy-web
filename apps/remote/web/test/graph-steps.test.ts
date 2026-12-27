// SPDX-License-Identifier: Apache-2.0
// The step bar outside the browser: the protocol keeps a valid node_states
// and drops an invalid one, the layout merges steps only past the cap, the
// accessible name reads the full list of states, and a row draws the step
// bar only when the counters allow it.

import { describe, expect, it } from "vitest";
import { parseGraphSummary } from "../src/graphs-protocol.js";
import type { NodeStateWord } from "../src/graphs-protocol.js";
import { STEP_BAR_MAX_SEGMENTS, layoutSteps, stepBarLabel } from "../src/graph-steps.js";
import { renderGraphsList } from "../src/graphs-list.js";
import type { GraphSummary } from "../src/graphs-protocol.js";

function summary(overrides: Partial<GraphSummary> = {}): GraphSummary {
  return {
    id: "g1",
    name: "palette-loop",
    status: "running",
    workdir: "",
    current_spec: "Draw the plate",
    current_node: "",
    done: 1,
    total: 4,
    node_done: 3,
    node_total: 6,
    blocked: false,
    updated_at: 0,
    ...overrides,
  };
}

function wire(overrides: Record<string, unknown>): Record<string, unknown> {
  return { id: "g1", name: "n", status: "running", ...overrides };
}

describe("node_states on the protocol", () => {
  it("keeps a list of exactly the four state words", () => {
    const parsed = parseGraphSummary(wire({ node_states: ["passed", "current", "approval", "pending"] }));
    expect(parsed?.node_states).toEqual(["passed", "current", "approval", "pending"]);
  });

  it("reads any other value as absent, never as an error", () => {
    for (const bad of ["passed", ["passed", "done"], [1, 2], null, {}]) {
      const parsed = parseGraphSummary(wire({ node_states: bad }));
      expect(parsed).not.toBeNull();
      expect(parsed?.node_states).toBeUndefined();
    }
  });
});

describe("layoutSteps", () => {
  it("draws one segment per node when there are 16 or fewer", () => {
    const states: NodeStateWord[] = ["passed", "passed", "current", "pending", "pending", "pending"];
    const segments = layoutSteps(states);
    expect(segments).toHaveLength(6);
    expect(segments.map((segment) => segment.count)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(segments[2]).toEqual({ state: "current", first: 2, count: 1, distance: 0 });
  });

  it("merges the oldest passed nodes first for 20 states", () => {
    const states: NodeStateWord[] = [
      ...Array<NodeStateWord>(10).fill("passed"),
      "current",
      ...Array<NodeStateWord>(9).fill("pending"),
    ];
    const segments = layoutSteps(states);
    expect(segments).toHaveLength(STEP_BAR_MAX_SEGMENTS);
    expect(segments[0]).toMatchObject({ state: "passed", first: 0, count: 5 });
    expect(segments.slice(1, 6).map((segment) => segment.count)).toEqual([1, 1, 1, 1, 1]);
    expect(segments.every((segment, index) => index === 0 || segment.count === 1)).toBe(true);
  });

  it("falls back to one segment per state when merges cannot fit", () => {
    const states: NodeStateWord[] = Array.from({ length: 40 }, (_, index) =>
      index % 2 === 0 ? "passed" : "approval",
    );
    const segments = layoutSteps(states);
    expect(segments).toHaveLength(2);
    expect(segments.map((segment) => segment.state)).toEqual(["approval", "passed"]);
    expect(segments[0].count).toBe(20);
    expect(segments[1].count).toBe(20);
  });

  it("keeps the current node visible in its own segment in every case", () => {
    const cases: NodeStateWord[][] = [
      ["passed", "current", "pending"],
      [...Array<NodeStateWord>(20).fill("passed"), "current", ...Array<NodeStateWord>(9).fill("pending")],
      Array.from({ length: 40 }, (_, index) => (index % 2 === 0 ? "passed" : "approval")),
    ];
    for (const states of cases) {
      const segments = layoutSteps(states);
      const current = states.findIndex((state) => state === "current" || state === "approval");
      const covering = segments.find((segment) => segment.first <= current && current < segment.first + segment.count);
      expect(covering).toBeDefined();
      expect(covering?.distance).toBe(0);
      expect(covering?.state).toBe(states[current]);
    }
  });
});

describe("stepBarLabel", () => {
  it("reads the four examples of the accessible name", () => {
    const names: [NodeStateWord[], string][] = [
      [["pending", "pending", "pending", "pending", "pending", "pending"], "0 of 6 steps done"],
      [["passed", "passed", "passed", "current", "pending", "pending"], "3 of 6 steps done, step 4 running"],
      [["passed", "passed", "passed", "passed", "passed", "approval"], "5 of 6 steps done, step 6 waiting for approval"],
      [Array<NodeStateWord>(6).fill("passed"), "6 of 6 steps done"],
    ];
    for (const [states, name] of names) {
      expect(stepBarLabel(states)).toBe(name);
    }
  });
});

describe("the row's bar", () => {
  const states: NodeStateWord[] = ["passed", "passed", "current", "pending", "pending", "pending"];

  function rowFor(overrides: Partial<GraphSummary>): HTMLElement {
    const root = document.createElement("div");
    renderGraphsList(root, [summary(overrides)], { onOpen: () => {} }, true);
    return root.querySelector(".graph-row") as HTMLElement;
  }

  it("draws the step bar with its accessible name", () => {
    const row = rowFor({ node_states: states, node_done: 2, node_total: 6 });
    const bar = row.querySelector(".step-bar");
    expect(bar?.getAttribute("role")).toBe("img");
    expect(bar?.getAttribute("aria-label")).toBe("2 of 6 steps done, step 3 running");
    expect(bar?.querySelectorAll(".step-seg")).toHaveLength(6);
    expect(row.querySelector(".progress-fill")).toBeNull();
  });

  it("keeps today's count-only row when node_total is zero, states or not", () => {
    const row = rowFor({ node_states: states, node_done: 0, node_total: 0 });
    expect(row.querySelector(".step-bar")).toBeNull();
    expect(row.querySelector(".progress")).toBeNull();
  });

  it("draws the percent bar when the length differs from node_total", () => {
    const row = rowFor({ node_states: states, node_done: 2, node_total: 7 });
    expect(row.querySelector(".step-bar")).toBeNull();
    expect((row.querySelector(".progress-fill") as HTMLElement).style.width).toBe("29%");
  });
});
