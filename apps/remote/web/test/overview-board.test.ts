// SPDX-License-Identifier: Apache-2.0
// Unit tests for the computer Overview graphs board: directory basename,
// section splitting, segmented spec progress bar, card and finished row
// markup, empty state, sync dot updates, and open callbacks.

import { describe, expect, it, vi } from "vitest";
import {
  dirBasename,
  finishedRow,
  graphCard,
  isFinishedGraph,
  renderGraphsBoard,
  specSegments,
} from "../src/overview-board.js";
import type { GraphSummary } from "../src/protocol.js";

function summary(overrides: Partial<GraphSummary> = {}): GraphSummary {
  return {
    id: "g1",
    name: "palette-loop",
    status: "running",
    workdir: "/home/u/demo",
    current_spec: "Draw the plate",
    current_node: "implementer",
    done: 1,
    total: 4,
    blocked: false,
    updated_at: 0,
    ...overrides,
  };
}

describe("overview board helpers", () => {
  it("extracts the directory basename without trailing slashes", () => {
    expect(dirBasename("/home/u/demo")).toBe("demo");
    expect(dirBasename("/home/u/demo/")).toBe("demo");
    expect(dirBasename("demo")).toBe("demo");
    expect(dirBasename("")).toBe("");
  });

  it("places only unblocked completed graphs without approval in Finished", () => {
    expect(isFinishedGraph(summary({ status: "completed", blocked: false }))).toBe(true);
    expect(isFinishedGraph(summary({ status: "completed", blocked: true }))).toBe(false);
    expect(isFinishedGraph(summary({ status: "running", node_states: ["passed", "approval"] }))).toBe(false);
    expect(isFinishedGraph(summary({ status: "paused" }))).toBe(false);
    expect(isFinishedGraph(summary({ status: "failed" }))).toBe(false);
  });

  it("builds a segmented bar with 13 filled and 1 current out of 17 specs", () => {
    const html = specSegments(13, 17, "running");
    const host = document.createElement("div");
    host.innerHTML = html;
    expect(host.querySelectorAll(".spec-seg")).toHaveLength(17);
    expect(host.querySelectorAll('.spec-seg[data-seg="done"]')).toHaveLength(13);
    expect(host.querySelectorAll('.spec-seg[data-seg="current"]')).toHaveLength(1);
    expect(host.querySelectorAll('.spec-seg[data-seg="pending"]')).toHaveLength(3);
    expect(host.querySelector(".spec-bar")?.getAttribute("aria-label")).toBe(
      "13 of 17 specs done, spec 14 current",
    );
  });

  it("omits the current marker when all specs are done or total is zero", () => {
    expect(specSegments(0, 0, "running")).toBe("");
    const host = document.createElement("div");
    host.innerHTML = specSegments(5, 5, "running");
    expect(host.querySelectorAll('.spec-seg[data-seg="done"]')).toHaveLength(5);
    expect(host.querySelectorAll('.spec-seg[data-seg="current"]')).toHaveLength(0);
  });

  it("renders waiting cards with waiting text and data-status", () => {
    const host = document.createElement("div");
    host.innerHTML = graphCard(
      summary({ id: "g-wait", status: "running", blocked: false, node_states: ["passed", "approval"] }),
    );
    const card = host.querySelector(".graph-card") as HTMLElement;
    expect(card.getAttribute("data-status")).toBe("waiting");
    expect(card.querySelector(".status-word")?.textContent).toBe("waiting");
  });

  it("renders failed cards with failed text and data-status and no nested controls", () => {
    const host = document.createElement("div");
    host.innerHTML = graphCard(summary({ id: "g-fail", status: "failed", current_node: "gate" }));
    const card = host.querySelector(".graph-card") as HTMLElement;
    expect(card.getAttribute("data-status")).toBe("failed");
    expect(card.querySelector(".status-word")?.textContent).toBe("failed");
    expect(card.querySelector(".graph-card-node")?.textContent).toBe("gate");
    expect(card.querySelector(".graph-dir")?.textContent).toBe("demo");
    expect(card.querySelector(".graph-specs-count")?.textContent).toBe("1 of 4 specs");
    expect(card.querySelectorAll("button")).toHaveLength(0);
  });

  it("renders finished rows with basename and spec count wording", () => {
    const host = document.createElement("div");
    host.innerHTML = finishedRow(
      summary({ id: "g-done", name: "archive-run", status: "completed", workdir: "/home/u/archive", done: 71, total: 71 }),
    );
    expect(host.querySelector(".graph-name")?.textContent).toBe("archive-run");
    expect(host.querySelector(".graph-dir")?.textContent).toBe("archive");
    expect(host.querySelector(".graph-specs-total")?.textContent).toBe("71 specs");
  });
});

describe("renderGraphsBoard", () => {
  it("splits attention, running, and finished graphs and wires onOpen", () => {
    const root = document.createElement("div");
    const onOpen = vi.fn();
    renderGraphsBoard(
      root,
      [
        summary({ id: "g-run", name: "run-one", status: "running" }),
        summary({ id: "g-wait", name: "wait-one", status: "running", blocked: true }),
        summary({ id: "g-approval", name: "approval-one", status: "running", node_states: ["passed", "approval"] }),
        summary({ id: "g-pause", name: "pause-one", status: "paused" }),
        summary({ id: "g-fail", name: "fail-one", status: "failed" }),
        summary({ id: "g-done", name: "done-one", status: "completed", done: 71, total: 71 }),
      ],
      { onOpen },
      true,
    );
    expect(root.querySelector(".graph-board-title")?.textContent).toBe("Needs attention 4");
    expect(root.querySelectorAll('[data-board-section="attention"] .graph-card')).toHaveLength(4);
    expect(root.querySelector('[data-board-section="running"] h2')?.textContent).toBe("Running 1");
    expect(root.querySelectorAll('[data-board-section="running"] .graph-card')).toHaveLength(1);
    expect(root.querySelector('[data-board-section="finished"] h2')?.textContent).toBe("Finished 1");
    expect(root.querySelectorAll('[data-board-section="finished"] .graph-finished-row')).toHaveLength(1);
    const sections = [...root.querySelectorAll("[data-board-section]")].map((el) =>
      el.getAttribute("data-board-section"),
    );
    expect(sections).toEqual(["attention", "running", "finished"]);
    (root.querySelector('[data-graph="g-run"]') as HTMLButtonElement).click();
    (root.querySelector('[data-graph="g-done"]') as HTMLButtonElement).click();
    expect(onOpen).toHaveBeenNthCalledWith(1, "g-run", "run-one");
    expect(onOpen).toHaveBeenNthCalledWith(2, "g-done", "done-one");
  });

  it("omits Needs attention when no graphs are blocked, waiting, failed, or paused", () => {
    const root = document.createElement("div");
    renderGraphsBoard(
      root,
      [
        summary({ id: "g-run-1", name: "run-one", status: "running" }),
        summary({ id: "g-run-2", name: "run-two", status: "running" }),
        summary({ id: "g-done", name: "done-one", status: "completed", done: 3, total: 3 }),
      ],
      { onOpen: () => {} },
      true,
    );
    expect(root.querySelector('[data-board-section="attention"]')).toBeNull();
    expect(root.querySelector(".graph-board-title")?.textContent).toBe("Running 2");
    expect(root.querySelector('[data-board-section="finished"] h2')?.textContent).toBe("Finished 1");
  });

  it("includes the count when only finished graphs exist", () => {
    const root = document.createElement("div");
    renderGraphsBoard(
      root,
      [
        summary({ id: "g-done-1", name: "done-one", status: "completed", done: 2, total: 2 }),
        summary({ id: "g-done-2", name: "done-two", status: "completed", done: 4, total: 4 }),
      ],
      { onOpen: () => {} },
      true,
    );
    expect(root.querySelector('[data-board-section="attention"]')).toBeNull();
    expect(root.querySelector('[data-board-section="running"]')).toBeNull();
    expect(root.querySelector(".graph-board-title")?.textContent).toBe("Finished 2");
  });

  it("shows one empty line when there are no graphs", () => {
    const root = document.createElement("div");
    renderGraphsBoard(root, [], { onOpen: () => {} }, true);
    expect(root.querySelector(".graph-board-empty")?.textContent).toBe("No graphs on this machine");
    expect(root.querySelectorAll(".graph-card")).toHaveLength(0);
    expect(root.querySelectorAll(".graph-finished-row")).toHaveLength(0);
  });
});
