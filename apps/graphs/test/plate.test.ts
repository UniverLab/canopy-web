// SPDX-License-Identifier: Apache-2.0
/**
 * The Canopy plates: one snapshot per official example graph plus the
 * polish-shaped fixture, the structural invariants behind every snapshot
 * (no overlapping shapes, every edge endpoint drawn, fail routes dashed
 * red, the infra node in the lower lane), the node plate, and the
 * sixty-node render budget.
 */
import { describe, expect, it } from "vitest";
import helloGraph from "./fixtures/graphs/hello-graph/graph.json" with { type: "json" };
import qualityBubble from "./fixtures/graphs/quality-bubble/graph.json" with { type: "json" };
import singleCommitter from "./fixtures/graphs/single-committer/graph.json" with { type: "json" };
import specLoop from "./fixtures/graphs/spec-loop/graph.json" with { type: "json" };
import canopyBuilder from "./fixtures/graphs/canopy-builder/graph.json" with { type: "json" };
import adversarialDeveloper from "./fixtures/graphs/adversarial-developer/graph.json" with { type: "json" };
import reviewPanel from "./fixtures/patterns/review-panel.figure.json" with { type: "json" };
import resilientMembers from "./fixtures/patterns/resilient-members.figure.json" with { type: "json" };
import {
  classOf,
  parseDocument,
  structureOf,
  withoutErrorEdges,
  type GraphDocument,
  type NodeDocument,
} from "../../../packages/plate/document.js";
import { renderNodePlate, renderPlate } from "../../../packages/plate/render.js";
import { layoutPlate } from "../../../packages/plate/layout.js";
import { GROUP_LABEL_CHAR, GROUP_LABEL_PAD, ROOMY_GROUP_SIZING, clipForChar, clipGroupText, groupWidth } from "../../../packages/plate/units.js";
import { CHANNEL_DX } from "../../../packages/plate/channel-offsets.js";
import { nodeBox } from "../../../packages/plate/vocabulary.js";
import { mulberry32 } from "../../../packages/plate/walk.js";
import { BUNDLED_PATTERNS } from "../src/patterns-data.generated.js";
import { ROUND_ROBIN_GRAPH, TUI_POLISH_GRAPH, sixtyNodeGraph } from "./plate-fixture.js";

const GRAPHS: Array<[string, GraphDocument]> = [
  ["hello-graph", helloGraph as unknown as GraphDocument],
  ["quality-bubble", qualityBubble as unknown as GraphDocument],
  ["single-committer", singleCommitter as unknown as GraphDocument],
  ["spec-loop", specLoop as unknown as GraphDocument],
  ["canopy-tui-polish", TUI_POLISH_GRAPH],
  ["review-panel", reviewPanel as unknown as GraphDocument],
  ["resilient-members", resilientMembers as unknown as GraphDocument],
];

interface Box {
  name: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  lane: string;
}

interface Edge {
  cls: string;
  from: string;
  to: string;
}

/** The drawn node shapes: centres, sizes and lanes from their data attributes. */
function nodeBoxes(svg: string): Box[] {
  const boxes: Box[] = [];
  const pattern =
    /<g class="node shape-[a-z]+" data-name="([^"]+)" data-cx="(-?[\d.]+)" data-cy="(-?[\d.]+)" data-w="(-?[\d.]+)" data-h="(-?[\d.]+)" data-rank="\d+" data-lane="(main|infra|handler)"[^>]*>/g;
  for (const match of svg.matchAll(pattern)) {
    boxes.push({
      name: match[1] ?? "",
      cx: Number(match[2]),
      cy: Number(match[3]),
      w: Number(match[4]),
      h: Number(match[5]),
      lane: match[6] ?? "main",
    });
  }
  return boxes;
}

/** The drawn edges: classes and endpoints from their data attributes. */
function drawnEdges(svg: string): Edge[] {
  const edges: Edge[] = [];
  const pattern =
    /<path class="edge ([a-z]+)" d="[^"]*"( marker-end="url\(#[a-z0-9-]+\)")? data-from="([^"]+)" data-to="([^"]+)"\/>/g;
  for (const match of svg.matchAll(pattern)) {
    edges.push({ cls: match[1] ?? "", from: match[3] ?? "", to: match[4] ?? "" });
  }
  return edges;
}

interface DrawnPath {
  cls: string;
  d: string;
  marker: string | null;
  from: string;
  to: string;
}

/** The drawn edge paths with their marker-end and data, for arrowhead checks. */
function drawnPaths(svg: string): DrawnPath[] {
  const paths: DrawnPath[] = [];
  const pattern =
    /<path class="edge ([a-z]+)" d="([^"]*)"( marker-end="url\(#([a-z0-9-]+)\)")? data-from="([^"]+)" data-to="([^"]+)"\/>/g;
  for (const match of svg.matchAll(pattern)) {
    paths.push({ cls: match[1] ?? "", d: match[2] ?? "", marker: match[4] ?? null, from: match[5] ?? "", to: match[6] ?? "" });
  }
  return paths;
}

interface DrawnHead {
  cls: string;
  d: string;
  marker: string | null;
  from: string;
  to: string;
}

/** The arrowhead stubs with their marker-end and data: one per marker-carrying edge, ending at the target border. */
function drawnHeads(svg: string): DrawnHead[] {
  const heads: DrawnHead[] = [];
  const pattern =
    /<path class="edge head ([a-z]+)" d="([^"]*)"( marker-end="url\(#([a-z0-9-]+)\)")? data-from="([^"]+)" data-to="([^"]+)"\/>/g;
  for (const match of svg.matchAll(pattern)) {
    heads.push({ cls: match[1] ?? "", d: match[2] ?? "", marker: match[4] ?? null, from: match[5] ?? "", to: match[6] ?? "" });
  }
  return heads;
}

/** The drawn ensemble boxes: name and outline rect. */
function groupBoxes(svg: string): Box[] {
  const boxes: Box[] = [];
  const pattern =
    /<g class="ensemble" data-name="([^"]+)"><rect class="group-box" x="(-?[\d.]+)" y="(-?[\d.]+)" width="(-?[\d.]+)" height="(-?[\d.]+)"[^>]*>/g;
  for (const match of svg.matchAll(pattern)) {
    const x = Number(match[2]);
    const y = Number(match[3]);
    const w = Number(match[4]);
    const h = Number(match[5]);
    boxes.push({ name: match[1] ?? "", cx: x + w / 2, cy: y + h / 2, w, h, lane: "main" });
  }
  return boxes;
}

/** The last endpoint of a cubic path string. */
function pathEnd(d: string): [number, number] {
  const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  return [nums[nums.length - 2] ?? Number.NaN, nums[nums.length - 1] ?? Number.NaN];
}

/**
 * Whether a point sits inside a box. The box shrinks by a hair so a tip
 * exactly on the border (a group endpoint, already exact) counts as out,
 * while a tip at the centre — the bug this guards — still counts as in.
 */
function inside(box: Box, x: number, y: number): boolean {
  const w = box.w / 2 - 0.05;
  const h = box.h / 2 - 0.05;
  return x >= box.cx - w && x <= box.cx + w && y >= box.cy - h && y <= box.cy + h;
}

/** The drawn ensemble names. */
function drawnGroups(svg: string): string[] {
  return [...svg.matchAll(/<g class="ensemble" data-name="([^"]+)">/g)].map((match) => match[1] ?? "");
}

/** The member-chip centres inside the group outlines. */
function memberCentres(svg: string): number[] {
  return [...svg.matchAll(/<g class="member" data-name="[^"]+" data-i="\d+" data-cx="(-?[\d.]+)" data-cy="(-?[\d.]+)"[^>]*>/g)]
    .map((match) => Number(match[2]));
}

function overlaps(a: Box, b: Box): boolean {
  return Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 && Math.abs(a.cy - b.cy) < (a.h + b.h) / 2;
}

describe("plate snapshots", () => {
  for (const [name, document] of GRAPHS) {
    it(`draws ${name} as a plate`, () => {
      expect(renderPlate(document)).toMatchSnapshot();
    });
  }
});

describe("plate invariants", () => {
  for (const [name, document] of GRAPHS) {
    const svg = renderPlate(document);
    it(`${name}: no two node shapes overlap`, () => {
      const boxes = nodeBoxes(svg);
      expect(boxes.length).toBeGreaterThan(0);
      for (let a = 0; a < boxes.length; a += 1) {
        for (let b = a + 1; b < boxes.length; b += 1) {
          expect(overlaps(boxes[a] as Box, boxes[b] as Box), `${(boxes[a] as Box).name} vs ${(boxes[b] as Box).name}`).toBe(false);
        }
      }
    });

    it(`${name}: every edge endpoint is a drawn node`, () => {
      const drawn = new Set([...nodeBoxes(svg).map((box) => box.name), ...drawnGroups(svg)]);
      const edges = drawnEdges(svg);
      expect(edges.length).toBeGreaterThan(0);
      for (const edge of edges) {
        expect(drawn.has(edge.from), `from ${edge.from}`).toBe(true);
        expect(drawn.has(edge.to), `to ${edge.to}`).toBe(true);
      }
    });

    it(`${name}: fail routes carry the fail class, and only they do`, () => {
      const routes = structureOf(document)?.routes ?? [];
      const failRoutes = new Set(
        routes.filter((route) => route.via === "fail").map((route) => `${route.from}→${route.to}`),
      );
      expect(failRoutes.size).toBeGreaterThan(0);
      const rendered = new Map<string, string[]>();
      for (const edge of drawnEdges(svg)) {
        if (edge.cls === "order") {
          continue;
        }
        const key = `${edge.from}→${edge.to}`;
        rendered.set(key, [...(rendered.get(key) ?? []), edge.cls]);
      }
      for (const key of failRoutes) {
        expect(rendered.get(key), key).toContain("fail");
      }
      for (const [key, classes] of rendered) {
        expect(classes.includes("fail") ? failRoutes.has(key) : true, key).toBe(true);
      }
    });

    it(`${name}: the svg is labelled`, () => {
      expect(svg).toContain(`<svg class="plate-svg plate-h" viewBox="0 0 `);
      expect(svg).toContain(`role="img"`);
      expect(svg).toContain(`<title>${name}</title>`);
      expect(svg).toMatch(/<desc>Nodes in order: [^<]+<\/desc>/);
    });
  }

  it("hello-graph: the error destination leaves the flow for the band below", () => {
    const svg = renderPlate(helloGraph as unknown as GraphDocument, undefined, undefined, "plate", {
      errorEdges: true,
    });
    const boxes = nodeBoxes(svg);
    // `tests` is the infra node and an error destination: the band wins, and
    // no unit keeps the lower row.
    expect(boxes.filter((box) => box.lane === "handler").map((box) => box.name)).toEqual(["tests"]);
    expect(boxes.some((box) => box.lane === "infra")).toBe(false);
    const mainBottom = Math.max(
      ...boxes.filter((box) => box.lane === "main").map((box) => box.cy),
    );
    const tests = boxes.find((box) => box.name === "tests") as Box;
    expect(tests.cy).toBeGreaterThan(mainBottom);
  });

  it("an infra node the flow still passes draws in the lower lane", () => {
    const document: GraphDocument = {
      name: "infra-lane",
      nodes: [
        { name: "start", kind: "check", position: 1, config: {} },
        { name: "work", kind: "agent", position: 2, config: {} },
        { name: "monitor", kind: "agent", position: 3, config: {} },
      ],
      edges: [
        { from_node: "start", to_node: "work", condition: "pass" },
        { from_node: "work", to_node: "monitor", condition: "always" },
      ],
      infra_node: "monitor",
    };
    const svg = renderPlate(document);
    const boxes = nodeBoxes(svg);
    expect(boxes.filter((box) => box.lane === "infra").map((box) => box.name)).toEqual(["monitor"]);
    const mainBottom = Math.max(
      ...boxes.filter((box) => box.lane === "main").map((box) => box.cy),
      ...memberCentres(svg),
    );
    const monitor = boxes.find((box) => box.name === "monitor") as Box;
    expect(monitor.cy).toBeGreaterThan(mainBottom);
  });

  it("draws the handler band between the main flow and the infra lane", () => {
    const document: GraphDocument = {
      name: "band-infra",
      nodes: [
        { name: "start", kind: "check", position: 1, config: {} },
        { name: "work", kind: "agent", position: 2, config: {} },
        { name: "retry", kind: "agent", position: 3, config: {} },
        { name: "monitor", kind: "agent", position: 4, config: {} },
      ],
      edges: [
        { from_node: "start", to_node: "work", condition: "pass" },
        { from_node: "work", to_node: "retry", condition: "fail" },
        { from_node: "work", to_node: "monitor", condition: "always" },
      ],
      infra_node: "monitor",
    };
    const svg = renderPlate(document);
    const boxes = nodeBoxes(svg);
    expect(boxes.filter((box) => box.lane === "handler").map((box) => box.name)).toEqual(["retry"]);
    expect(boxes.filter((box) => box.lane === "infra").map((box) => box.name)).toEqual(["monitor"]);
    const mainBottom = Math.max(
      ...boxes.filter((box) => box.lane === "main").map((box) => box.cy),
    );
    const retry = boxes.find((box) => box.name === "retry") as Box;
    const monitor = boxes.find((box) => box.name === "monitor") as Box;
    expect(retry.cy).toBeGreaterThan(mainBottom);
    expect(monitor.cy).toBeGreaterThan(retry.cy + retry.h / 2);
  });

  it("canopy-tui-polish: resilience leaves the flow, Commit is filled", () => {
    const svg = renderPlate(TUI_POLISH_GRAPH, undefined, undefined, "plate", { errorEdges: true });
    const boxes = nodeBoxes(svg);
    expect(boxes.filter((box) => box.lane === "handler").map((box) => box.name)).toEqual([
      "resilience",
    ]);
    const mainBottom = Math.max(
      ...boxes.filter((box) => box.lane === "main").map((box) => box.cy),
    );
    const resilience = boxes.find((box) => box.name === "resilience") as Box;
    expect(resilience.cy).toBeGreaterThan(mainBottom);
    expect(svg).toContain(`<g class="node shape-commit" data-name="Commit"`);
    expect(svg).toContain("PARALLEL · 2/3");
    expect(svg).toContain("CASCADE · 2");
    expect(svg).toContain(`<g class="member" data-name="proposers" data-i="1"`);
    expect(svg).toContain(`<g class="member" data-name="proposers" data-i="3"`);
  });

  it("hello-graph: the escalate route reads as pass, the error as a mark and a bus", () => {
    const svg = renderPlate(helloGraph as unknown as GraphDocument, undefined, undefined, "plate", {
      errorEdges: true,
    });
    const edges = drawnEdges(svg);
    const escalate = edges.find((edge) => edge.from === "triage" && edge.to === "implementer");
    expect(escalate?.cls).toBe("pass");
    // implementer → tests is an error into the error destination: grouped as
    // one short mark and one amber bus, never a drawn edge across the plate.
    expect(edges.some((edge) => edge.cls === "error" && edge.to === "tests")).toBe(false);
    expect(svg).toContain(`<text class="mark mark-error"`);
    expect(svg).toContain(`data-from="implementer">⚡</text>`);
    expect(svg).toContain(`<path class="edge error bus"`);
    expect(svg).toContain(`data-bus="tests"`);
  });

  it("withoutErrorEdges drops error edges and wirings but keeps every node", () => {
    const parsed = parseDocument(helloGraph);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      return;
    }
    expect(parsed.edges.some((edge) => classOf(edge.condition) === "error")).toBe(true);
    const stripped = withoutErrorEdges(parsed);
    expect(stripped.edges.some((edge) => classOf(edge.condition) === "error")).toBe(false);
    expect(stripped.edges.length).toBeLessThan(parsed.edges.length);
    expect(stripped.nodes.map((node) => node.name)).toEqual(parsed.nodes.map((node) => node.name));
    expect(stripped.infra).toBe(parsed.infra);
    const ensembleDoc = parseDocument({
      name: "ensemble-error-entry",
      nodes: [{ name: "start", kind: "check", position: 1, config: {} }],
      edges: [],
      ensembles: [
        {
          name: "panel",
          entry_from_node: "start",
          entry_condition: "error",
          extra_entry_sources: [{ from_node: "start", condition: "error" }],
        },
      ],
    });
    expect(ensembleDoc).not.toBeNull();
    if (ensembleDoc === null) {
      return;
    }
    const strippedEnsemble = withoutErrorEdges(ensembleDoc);
    expect(strippedEnsemble.ensembles).toHaveLength(1);
    expect(strippedEnsemble.ensembles[0]?.entryFrom).toBeNull();
    expect(strippedEnsemble.ensembles[0]?.extraEntries).toEqual([]);
    expect(strippedEnsemble.ensembles.map((ensemble) => ensemble.name)).toEqual(["panel"]);
  });

  it("single-committer: the entry check is a chip, the router-less gate a diamond", () => {
    const svg = renderPlate(singleCommitter as unknown as GraphDocument);
    expect(svg).toContain(`<g class="node shape-chip" data-name="start-check"`);
    expect(svg).toContain(`<g class="node shape-agent" data-name="committer"`);
    expect(svg).toContain("PARALLEL · 2/2");
  });

  it("paints the error arrowhead amber over the flow's teal", () => {
    const svg = renderPlate(TUI_POLISH_GRAPH);
    expect(svg).toContain(
      `.plate-svg #plate-arrow-error path{fill:var(--attention,#ffb454);fill-opacity:.7}`,
    );
    expect(svg).not.toContain(`#plate-arrow-error path{fill:#e8f6f1`);
  });

  it("draws a round-robin group's third subtitle shape", () => {
    const svg = renderPlate(ROUND_ROBIN_GRAPH);
    expect(svg).toContain("ROUND ROBIN · 2 members");
    expect(svg).toContain("<title>rotators · 1/2 members</title>");
    expect(svg).toMatchSnapshot();
  });

  it("clips a wide ensemble title with … and keeps the full name and count in its tooltip", () => {
    const wide: GraphDocument = {
      name: "wide-title",
      nodes: [
        { name: "before", kind: "agent", position: 1, config: {} },
        { name: "after", kind: "agent", position: 2, config: {} },
      ],
      edges: [],
      ensembles: [
        {
          name: "implementation-specialists",
          kind: "parallel",
          min_pass: 2,
          members: [{}, {}, {}],
          entry_from_node: "before",
          entry_condition: "pass",
          on_pass_to: "after",
        },
      ],
    };
    const svg = renderPlate(wide);
    expect(svg).toContain("<title>implementation-specialists · 2/3 members</title>");
    const title = svg.match(/<text class="group-title"[^>]*>(?:<title>[^<]*<\/title>)?([^<]*)<\/text>/);
    expect(title?.[1]).toMatch(/…$/);
  });

  it("marks router route labels as edge labels, apart from node labels", () => {
    const svg = renderPlate(helloGraph as unknown as GraphDocument);
    expect(svg).toContain(`<text class="label edge-label"`);
    expect(svg).toContain(">escalate</text>");
    expect(svg).toContain(`<text class="label" x=`);
  });

  it("the token walks the main pass chain and rests under reduced motion", () => {
    const svg = renderPlate(specLoop as unknown as GraphDocument);
    expect(svg).toContain(`<circle class="token"`);
    expect(svg).toContain(`<animateMotion dur="`);
    expect(svg).toContain(`repeatCount="indefinite"`);
    expect(svg).toContain(`@media (prefers-reduced-motion:reduce){.plate-svg .token{display:none}}`);
  });

  it("draws nothing readable from an unreadable document", () => {
    expect(renderPlate("nope" as unknown as GraphDocument)).toBe("");
    expect(renderPlate({} as unknown as GraphDocument)).toBe("");
    expect(renderPlate({ nodes: [], edges: [] } as unknown as GraphDocument)).toBe("");
  });
});

describe("error edges", () => {
  /** One error-only node: `lonely` hangs off the flow by an error edge. */
  const ERROR_ONLY: GraphDocument = {
    name: "error-only",
    nodes: [
      { name: "start", kind: "check", position: 1, config: {} },
      { name: "work", kind: "agent", position: 2, config: {} },
      { name: "lonely", kind: "agent", position: 3, config: {} },
    ],
    edges: [
      { from_node: "start", to_node: "work", condition: "pass" },
      { from_node: "work", to_node: "lonely", condition: "error" },
    ],
  };

  it("omits error edges, marks and buses by default", () => {
    const svg = renderPlate(ERROR_ONLY);
    expect(svg).not.toContain(`class="edge error"`);
    expect(svg).not.toContain(`class="mark mark-error"`);
    expect(svg).not.toContain(`class="edge error bus"`);
  });

  it("keeps a node reachable only through error edges", () => {
    const svg = renderPlate(ERROR_ONLY);
    expect(svg).toContain(`data-name="lonely"`);
  });

  it("restores error edges, marks and buses on request", () => {
    const svg = renderPlate(ERROR_ONLY, undefined, undefined, "plate", { errorEdges: true });
    expect(svg).toContain(`class="mark mark-error"`);
    expect(svg).toContain(`data-name="lonely"`);
    const hello = renderPlate(helloGraph as unknown as GraphDocument, undefined, undefined, "plate", {
      errorEdges: true,
    });
    expect(hello).toContain(`class="edge error bus"`);
  });
});

describe("the node plate", () => {
  it("draws one agent node with its label below", () => {
    const svg = renderNodePlate({
      name: "hello-node",
      kind: "agent",
      config: { prompt_template: "Draft a plan." },
    });
    expect(svg).toContain(`<title>hello-node</title>`);
    expect(svg).toContain(`<g class="node shape-agent" data-name="hello-node"`);
    expect(svg).toContain(`>hello-node</text>`);
    expect(nodeBoxes(svg)).toHaveLength(1);
    expect(svg).toMatchSnapshot();
  });

  it("draws an ensemble node as a group of numbered member chips", () => {
    const ensemble: NodeDocument = {
      name: "ensemble-proposers",
      kind: "ensemble",
      config: { members: [{}, {}, {}] },
    };
    const svg = renderNodePlate(ensemble);
    expect(drawnGroups(svg)).toEqual(["ensemble-proposers"]);
    expect(nodeBoxes(svg)).toHaveLength(0);
    expect(svg).toContain(`data-i="1"`);
    expect(svg).toContain(`data-i="3"`);
    expect(svg).toContain("PARALLEL · 3/3");
    expect(svg).toMatchSnapshot();
  });

  it("draws a check with commit rights filled", () => {
    const svg = renderNodePlate({
      name: "commit-check",
      kind: "check",
      config: { command: "test HEAD", commit_rights: true },
    });
    expect(svg).toContain(`<g class="node shape-commit" data-name="commit-check"`);
  });
});

describe("the render budget", () => {
  it("renders a sixty-node graph in under fifty milliseconds", () => {
    const document = sixtyNodeGraph();
    const start = performance.now();
    const svg = renderPlate(document);
    const elapsed = performance.now() - start;
    expect(svg.length).toBeGreaterThan(0);
    expect(nodeBoxes(svg)).toHaveLength(60);
    expect(elapsed).toBeLessThan(50);
  });
});

describe("plate centring", () => {
  it("centres a single node in its viewBox", () => {
    const svg = renderNodePlate({ name: "solo", kind: "agent", config: {} });
    const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
    expect(viewBox).not.toBeNull();
    const boxes = nodeBoxes(svg);
    expect(boxes).toHaveLength(1);
    // Symmetric padding on a symmetric drawing: the node sits at the centre.
    expect(boxes[0]?.cx).toBe(Number(viewBox?.[1]) / 2);
  });

  it("centres a single rank horizontally", () => {
    const document: GraphDocument = {
      name: "rank",
      nodes: [
        { name: "aaa", kind: "agent", position: 1, config: {} },
        { name: "bbb", kind: "agent", position: 2, config: {} },
        { name: "ccc", kind: "agent", position: 3, config: {} },
      ],
      edges: [],
    };
    const layout = layoutPlate(document);
    expect(layout).not.toBeNull();
    for (const node of layout?.nodes ?? []) {
      expect(node.x).toBe((layout?.width ?? 0) / 2);
    }
  });
});

describe("plate rank geometry", () => {
  it("canopy-builder: no two groups overlap, and no group overlaps a main node", () => {
    const svg = renderPlate(canopyBuilder as unknown as GraphDocument);
    const mains = nodeBoxes(svg).filter((box) => box.lane === "main");
    const ensembles = groupBoxes(svg);
    expect(ensembles.length).toBeGreaterThan(1);
    for (let a = 0; a < ensembles.length; a += 1) {
      for (let b = a + 1; b < ensembles.length; b += 1) {
        expect(
          overlaps(ensembles[a] as Box, ensembles[b] as Box),
          `${ensembles[a]?.name} vs ${ensembles[b]?.name}`,
        ).toBe(false);
      }
      for (const node of mains) {
        expect(overlaps(ensembles[a] as Box, node), `${ensembles[a]?.name} vs ${node.name}`).toBe(
          false,
        );
      }
    }
  });

  it("canopy-builder: every single-unit rank sits on the flow axis", () => {
    const layout = layoutPlate(canopyBuilder as unknown as GraphDocument);
    expect(layout).not.toBeNull();
    const byRank = new Map<number, number[]>();
    for (const node of layout?.nodes ?? []) {
      if (node.lane !== "main") {
        continue;
      }
      byRank.set(node.rank, [...(byRank.get(node.rank) ?? []), node.y]);
    }
    for (const group of layout?.groups ?? []) {
      byRank.set(group.rank, [...(byRank.get(group.rank) ?? []), group.y]);
    }
    const singles = [...byRank.values()]
      .filter((ys) => ys.length === 1)
      .map((ys) => ys[0] ?? 0);
    expect(singles.length).toBeGreaterThan(1);
    for (const y of singles) {
      expect(y).toBe(singles[0]);
    }
  });

  it("a node-only plate keeps the 26-unit rank step", () => {
    const document = {
      name: "node-chain",
      nodes: [
        { name: "a", kind: "agent", position: 1, config: {} },
        { name: "b", kind: "agent", position: 2, config: {} },
        { name: "c", kind: "agent", position: 3, config: {} },
      ],
      edges: [
        { from_node: "a", to_node: "b", condition: "pass" },
        { from_node: "b", to_node: "c", condition: "pass" },
      ],
    } as unknown as GraphDocument;
    const layout = layoutPlate(document);
    expect(layout).not.toBeNull();
    const xs = (layout?.nodes ?? []).sort((a, b) => a.rank - b.rank).map((node) => node.x);
    expect(xs).toHaveLength(3);
    expect((xs[1] ?? 0) - (xs[0] ?? 0)).toBe(26);
    expect((xs[2] ?? 0) - (xs[1] ?? 0)).toBe(26);
  });
});

/**
 * The extent a drawn path actually reaches: its absolute M, L, H and V
 * points, and each Q by its control and end — the quadratic stays inside
 * its control hull, so the hull bounds the curve.
 */
function pathExtent(d: string): { minX: number; maxX: number; minY: number; maxY: number } {
  const extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const take = (x0: number, x1: number, y0: number, y1: number): void => {
    extent.minX = Math.min(extent.minX, x0);
    extent.maxX = Math.max(extent.maxX, x1);
    extent.minY = Math.min(extent.minY, y0);
    extent.maxY = Math.max(extent.maxY, y1);
  };
  let pen = { x: 0, y: 0 };
  for (const match of d.matchAll(/([MLHVQ])([^MLHVQ]*)/g)) {
    const values = (match[2] ?? "").trim().split(/[\s,]+/).filter((v) => v !== "").map(Number);
    if (match[1] === "Q") {
      for (let i = 0; i + 3 < values.length; i += 4) {
        const cx = values[i] ?? 0;
        const cy = values[i + 1] ?? 0;
        const x = values[i + 2] ?? 0;
        const y = values[i + 3] ?? 0;
        take(Math.min(pen.x, cx, x), Math.max(pen.x, cx, x), Math.min(pen.y, cy, y), Math.max(pen.y, cy, y));
        pen = { x, y };
      }
    } else if (match[1] === "H") {
      for (const x of values) {
        pen = { x, y: pen.y };
        take(pen.x, pen.x, pen.y, pen.y);
      }
    } else if (match[1] === "V") {
      for (const y of values) {
        pen = { x: pen.x, y };
        take(pen.x, pen.x, pen.y, pen.y);
      }
    } else {
      for (let i = 0; i + 1 < values.length; i += 2) {
        pen = { x: values[i] ?? 0, y: values[i + 1] ?? 0 };
        take(pen.x, pen.x, pen.y, pen.y);
      }
    }
  }
  return extent;
}

describe("plate bounds", () => {
  const documents: Array<[string, GraphDocument]> = [
    ...GRAPHS,
    ["canopy-builder", canopyBuilder as unknown as GraphDocument],
    ["adversarial-developer", adversarialDeveloper as unknown as GraphDocument],
    ["round-robin", ROUND_ROBIN_GRAPH],
    ...BUNDLED_PATTERNS.map((pattern): [string, GraphDocument] => [
      `pattern ${pattern.slug}`,
      JSON.parse(pattern.figure) as GraphDocument,
    ]),
  ];

  it("keeps every edge and the walk inside the viewBox, channels included", () => {
    for (const [name, document] of documents) {
      const layout = layoutPlate(document, mulberry32(7));
      expect(layout, name).not.toBeNull();
      if (layout === null) {
        continue;
      }
      const paths = [
        ...layout.edges.map((edge) => [`${edge.from}→${edge.to}`, edge.d] as const),
        ...(layout.walk === null ? [] : [["walk", layout.walk] as const]),
      ];
      for (const [label, d] of paths) {
        const reach = pathExtent(d);
        const where = `${name} ${label}: ${d}`;
        expect(reach.minX, where).toBeGreaterThanOrEqual(0);
        expect(reach.minY, where).toBeGreaterThanOrEqual(0);
        expect(reach.maxX, where).toBeLessThanOrEqual(layout.width);
        expect(reach.maxY, where).toBeLessThanOrEqual(layout.height);
      }
    }
  });

  it("canopy-builder: the highest fail channel tops out one padding below the viewBox top", () => {
    const layout = layoutPlate(canopyBuilder);
    const top = Math.min(
      ...(layout?.edges ?? []).filter((edge) => edge.cls === "fail").map((edge) => pathExtent(edge.d).minY),
    );
    expect(top).toBeCloseTo(10, 0);
  });
});

describe("harness colours", () => {
  it("paints a known harness stem and labels it", () => {
    const svg = renderNodePlate({ name: "impl", kind: "agent", config: { platform: "claude" } });
    expect(svg).toContain(`style="--nc:#d97757"`);
    expect(svg).toContain(`>claude</text>`);
    const model = renderNodePlate({ name: "impl", kind: "agent", config: { model: "deepseek-chat" } });
    expect(model).toContain(`style="--nc:#4d6bfe"`);
    expect(model).toContain(`>deepseek</text>`);
  });

  it("falls back to the Canopy teal with no label for an unknown harness", () => {
    const svg = renderNodePlate({ name: "impl", kind: "agent", config: { platform: "mystery" } });
    expect(svg).not.toContain("--nc:");
    expect(svg).not.toContain(`class="harness"`);
    expect(svg).toContain(`var(--nc, var(--canopy, #00a9a0))`);
  });

  it("paints ensemble members by their platform", () => {
    const svg = renderPlate(TUI_POLISH_GRAPH);
    expect(svg).toContain(`style="--nc:#57c7c3"`);
    expect(svg).toContain(`>codex</text>`);
  });

  it("fills nothing white", () => {
    for (const [name, document] of GRAPHS) {
      const svg = renderPlate(document);
      expect(svg, name).not.toContain("#fff");
      expect(svg, name).not.toContain("#FFF");
      expect(svg, name).not.toContain("var(--bg");
      expect(svg, name).not.toContain('fill="#fff"');
    }
  });
});

describe("fallback colours", () => {
  it("gives every look-kit token in the svg style its Canopy fallback", () => {
    for (const [name, document] of GRAPHS) {
      const svg = renderPlate(document);
      const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] ?? "";
      expect(style.length, name).toBeGreaterThan(0);
      expect(style, `${name} --canopy`).not.toMatch(/var\(--canopy(?!,)/);
      expect(style, `${name} --ink-dim`).not.toMatch(/var\(--ink-dim(?!,)/);
      expect(style, `${name} --font-mono`).not.toMatch(/var\(--font-mono(?!,)/);
      expect(style, `${name} --attention`).not.toMatch(/var\(--attention(?!,)/);
    }
  });

  it("fills and strokes harness-free agents and members teal without the look kit", () => {
    const svg = renderNodePlate({ name: "impl", kind: "agent", config: {} });
    const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] ?? "";
    expect(style).toContain(".plate-svg .node .shape{fill:color-mix(in srgb, var(--nc, var(--canopy, #00a9a0)) 22%, #04110f)");
    expect(style).toContain(".plate-svg .member-shape{fill:color-mix(in srgb, var(--nc, var(--canopy, #00a9a0)) 22%, #04110f)");
    expect(style).toContain(".plate-svg .shape-commit .shape{fill:color-mix(in srgb, var(--canopy, #00a9a0) 35%, #04110f)");
  });
});

describe("plate arrowheads", () => {
  const MARKER_SUFFIX: Record<string, string | null> = {
    pass: "arrow",
    fail: "arrow-fail",
    error: "arrow-error",
    order: null,
  };
  /** The marker id a class ends in under a plate's own id prefix. */
  const markerOf = (prefix: string, cls: string): string | null => {
    const suffix = MARKER_SUFFIX[cls];
    return suffix === null ? null : `${prefix}-${suffix}`;
  };
  for (const [name, document] of GRAPHS) {
    const svg = renderPlate(document);
    it(`${name}: every flow edge ends in its class marker, order edges none`, () => {
      expect(svg).toContain(`<marker id="plate-arrow"`);
      expect(svg).toContain(`<marker id="plate-arrow-fail"`);
      expect(svg).toContain(`<marker id="plate-arrow-error"`);
      const paths = drawnPaths(svg);
      expect(paths.length).toBeGreaterThan(0);
      const heads = drawnHeads(svg);
      const bare = paths.filter((path) => path.cls !== "order" && path.marker === null);
      // Non-vacuous: each catalogue graph draws at least one centre-run
      // edge, so the one-to-one head checks below fail when the head
      // stubs are gone instead of passing on two empty lists.
      expect(bare.length).toBeGreaterThan(0);
      for (const path of paths) {
        if (path.cls === "order") {
          expect(path.marker, `${path.cls} marker`).toBeNull();
          continue;
        }
        if (path.marker === null) {
          // A centre-run edge: its head stub carries the marker.
          const head = heads.find(
            (candidate) =>
              candidate.from === path.from && candidate.to === path.to && candidate.cls === path.cls,
          );
          expect(head, `${path.from}→${path.to} head`).toBeDefined();
          expect(head?.marker, `${path.cls} marker`).toBe(markerOf("plate", path.cls));
        } else {
          // A lane-routed edge keeps its marker on the path itself.
          expect(path.marker, `${path.cls} marker`).toBe(markerOf("plate", path.cls));
        }
      }
      // One head per centre-run edge, each matching a drawn path.
      expect(heads).toHaveLength(bare.length);
      for (const head of heads) {
        expect(
          bare.some(
            (path) => path.from === head.from && path.to === head.to && path.cls === head.cls,
          ),
          `${head.from}→${head.to} path`,
        ).toBe(true);
      }
    });

    it(`${name}: arrow tips land outside the target shape`, () => {
      const boxes = new Map(
        [...nodeBoxes(svg), ...groupBoxes(svg)].map((box) => [box.name, box] as const),
      );
      const tips: Array<{ to: string; d: string }> = [
        ...drawnHeads(svg),
        ...drawnPaths(svg).filter((path) => path.cls !== "order" && path.marker !== null),
      ];
      expect(tips.length).toBeGreaterThan(0);
      for (const tip of tips) {
        const box = boxes.get(tip.to);
        expect(box, `target box ${tip.to}`).toBeDefined();
        if (box === undefined) {
          continue;
        }
        const [x, y] = pathEnd(tip.d);
        expect(inside(box, x, y), `${tip.to} tip at ${x},${y}`).toBe(false);
      }
    });
  }
});

describe("marker scoping", () => {
  const ids = (svg: string): string[] =>
    [...svg.matchAll(/<marker id="([^"]+)"/g)].map((match) => match[1] ?? "");

  it("scopes distinct marker ids to two renders with different seeds", () => {
    const one = renderPlate(helloGraph as unknown as GraphDocument, undefined, mulberry32(7), "seed-one");
    const two = renderPlate(helloGraph as unknown as GraphDocument, undefined, mulberry32(7), "seed-two");
    expect(ids(one)).toEqual([
      "seed-one-arrow",
      "seed-one-arrow-fail",
      "seed-one-arrow-error",
    ]);
    expect(ids(two)).toEqual([
      "seed-two-arrow",
      "seed-two-arrow-fail",
      "seed-two-arrow-error",
    ]);
    expect(ids(one).some((id) => ids(two).includes(id))).toBe(false);
    // The stylesheet follows the ids into the plate's own style block.
    expect(one).toContain(`.plate-svg #seed-one-arrow path{`);
    expect(one).not.toContain(`#plate-arrow`);
  });
});

describe("the pattern figures", () => {
  /** The command letters of an edge path. */
  function commands(d: string): string[] {
    return d.match(/[A-Za-z]/g) ?? [];
  }

  /** The first endpoint of an edge path. */
  function pathStart(d: string): [number, number] {
    const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
    return [nums[0] ?? Number.NaN, nums[1] ?? Number.NaN];
  }

  /** The last endpoint of an edge path. */
  function pathEnd(d: string): [number, number] {
    const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
    return [nums[nums.length - 2] ?? Number.NaN, nums[nums.length - 1] ?? Number.NaN];
  }

  it("review-panel: the panel fail edge runs a channel above the row, never through it", () => {
    const layout = layoutPlate(reviewPanel as unknown as GraphDocument);
    expect(layout).not.toBeNull();
    const fail = layout?.edges.find((edge) => edge.from === "review-panel" && edge.to === "implement");
    expect(fail?.cls).toBe("fail");
    // A channel: only straight runs and rounded corners, from the centre
    // of the source to the centre of the target, topping out above the row.
    for (const letter of commands(fail?.d ?? "")) {
      expect("MLQ").toContain(letter);
    }
    const panel = layout?.groups.find((group) => group.name === "review-panel");
    const implement = layout?.nodes.find((node) => node.name === "implement");
    expect(panel).toBeDefined();
    expect(implement).toBeDefined();
    if (panel === undefined || implement === undefined || fail === undefined) {
      return;
    }
    const round = (value: number): number => Math.round(value * 100) / 100;
    expect(pathStart(fail.d)).toEqual([round(panel.x), round(panel.y)]);
    expect(pathEnd(fail.d)).toEqual([round(implement.x), round(implement.y)]);
    const rowTop = Math.min(
      ...(layout?.nodes ?? [])
        .filter((node) => node.lane === "main")
        .map((node) => node.y - nodeBox(node).hh),
    );
    expect(pathExtent(fail.d).minY).toBeLessThan(rowTop);
  });

  it("resilient-members: resilience ranks after start, the fail channels parted", () => {
    const layout = layoutPlate(resilientMembers as unknown as GraphDocument);
    expect(layout).not.toBeNull();
    const rank = new Map((layout?.nodes ?? []).map((node) => [node.name, node.rank]));
    expect(rank.get("resilience") ?? -1).toBeGreaterThan(rank.get("start") ?? Number.MAX_SAFE_INTEGER);
    expect(layout?.order).toEqual(["start", "resilience", "gate", "review"]);
    // All three fail edges draw as channels, and the two into start part lifts.
    const fails = (layout?.edges ?? []).filter((edge) => edge.cls === "fail");
    expect(fails).toHaveLength(3);
    for (const edge of fails) {
      for (const letter of commands(edge.d)) {
        expect("MLQ", `${edge.from}→${edge.to}: command ${letter}`).toContain(letter);
      }
    }
    const rises = fails.filter((edge) => edge.to === "start").map((edge) => pathExtent(edge.d).minY);
    expect(rises).toHaveLength(2);
    expect(new Set(rises).size).toBe(2);
  });

describe("router and join shapes", () => {
  const ROUTER_JOIN_GRAPH = {
    name: "router-join",
    nodes: [
      {
        name: "split",
        kind: "router",
        position: 1,
        config: {
          fanout: "subset",
          routes: [
            { label: "fast", description: "Quick path." },
            { label: "slow", description: "Careful path." },
          ],
        },
      },
      { name: "worker-a", kind: "agent", position: 2, config: {} },
      { name: "worker-b", kind: "agent", position: 3, config: {} },
      { name: "merge", kind: "join", position: 4, config: {} },
    ],
    edges: [
      { from_node: "split", to_node: "worker-a", condition: { route: "fast" } },
      { from_node: "split", to_node: "worker-b", condition: { route: "slow" } },
      { from_node: "worker-a", to_node: "merge", condition: "pass" },
      { from_node: "worker-b", to_node: "merge", condition: "pass" },
    ],
  } as unknown as GraphDocument;

  it("parseDocument keeps the router's route names", () => {
    const parsed = parseDocument(ROUTER_JOIN_GRAPH);
    expect(parsed?.nodes.find((node) => node.name === "split")?.routes).toEqual(["fast", "slow"]);
    expect(parsed?.nodes.find((node) => node.name === "merge")?.routes).toEqual([]);
  });

  it("a router fanning out subset to two agents converging on a join", () => {
    const svg = renderPlate(ROUTER_JOIN_GRAPH);
    expect(svg).toContain(`<g class="node shape-router" data-name="split"`);
    expect(svg).toContain(`<g class="node shape-join" data-name="merge"`);
    expect(svg).toContain(`<path class="shape-mark"`);
    expect(svg).toContain(`data-from="split" data-to="worker-a">fast</text>`);
    expect(svg).toContain(`data-from="split" data-to="worker-b">slow</text>`);
    expect(svg).not.toContain(`data-from="worker-a" data-to="merge">`);
    expect(svg).not.toContain(`data-from="worker-b" data-to="merge">`);
    expect(svg).toMatchSnapshot();
  });

  it("omits edge labels for unnamed routes leaving a router", () => {
    const doc = {
      name: "router-unnamed",
      nodes: [
        { name: "split", kind: "router", position: 1, config: { fanout: "one", routes: [] } },
        { name: "fallback", kind: "agent", position: 2, config: {} },
        { name: "finish", kind: "join", position: 3, config: {} },
      ],
      edges: [
        { from_node: "split", to_node: "fallback", condition: { route: "" } },
        { from_node: "split", to_node: "finish", condition: "pass" },
      ],
    } as unknown as GraphDocument;
    const layout = layoutPlate(doc);
    expect(layout?.edges.map((edge) => edge.label)).toEqual([null, null]);
    const svg = renderPlate(doc);
    expect(svg).not.toContain(`data-from="split" data-to="fallback">`);
    expect(svg).not.toContain(`data-from="split" data-to="finish">`);
  });

  it("ignores route conditions on non-routers and fail edges sharing endpoints with a route", () => {
    const doc = {
      name: "router-edge-classes",
      nodes: [
        { name: "split", kind: "router", position: 1, config: { routes: [{ label: "fast" }] } },
        { name: "gate", kind: "gate", position: 2, config: {} },
        { name: "after", kind: "agent", position: 3, config: {} },
      ],
      edges: [
        { from_node: "split", to_node: "gate", condition: "fail" },
        { from_node: "split", to_node: "gate", condition: { route: "fast" } },
        { from_node: "gate", to_node: "after", condition: { route: "ignored" } },
      ],
    } as unknown as GraphDocument;
    const layout = layoutPlate(doc);
    expect(layout?.edges.map((edge) => ({ from: edge.from, to: edge.to, cls: edge.cls, label: edge.label }))).toEqual([
      { from: "gate", to: "after", cls: "pass", label: null },
      { from: "split", to: "gate", cls: "fail", label: null },
      { from: "split", to: "gate", cls: "pass", label: "fast" },
    ]);
  });

  it("treats router and join layout rank and x positions like gate", () => {
    const makeDoc = (firstKind: string, secondKind: string) =>
      ({
        name: "rank-parity",
        nodes: [
          { name: "first", kind: firstKind, position: 1, config: {} },
          { name: "second", kind: secondKind, position: 2, config: {} },
        ],
        edges: [{ from_node: "first", to_node: "second", condition: "pass" }],
      }) as unknown as GraphDocument;
    const gateLayout = layoutPlate(makeDoc("gate", "gate"));
    const routerJoinLayout = layoutPlate(makeDoc("router", "join"));
    expect(routerJoinLayout?.nodes.map((node) => ({ name: node.name, rank: node.rank, x: node.x }))).toEqual(
      gateLayout?.nodes.map((node) => ({ name: node.name, rank: node.rank, x: node.x })),
    );
  });
});

  it("sinks failed into from one rank share the rank after it, in document order", () => {
    const twoSinks = {
      name: "two-sinks",
      nodes: [
        { name: "start", kind: "chip", position: 1, config: {} },
        { name: "left", kind: "agent", position: 2, config: {} },
        { name: "right", kind: "agent", position: 3, config: {} },
        { name: "sink-left", kind: "agent", position: 4, config: {} },
        { name: "sink-right", kind: "agent", position: 5, config: {} },
      ],
      edges: [
        { from_node: "start", to_node: "left", condition: "pass" },
        { from_node: "start", to_node: "right", condition: "pass" },
        { from_node: "left", to_node: "sink-left", condition: "fail" },
        { from_node: "right", to_node: "sink-right", condition: "fail" },
        { from_node: "sink-left", to_node: "start", condition: "pass" },
        { from_node: "sink-right", to_node: "start", condition: "pass" },
      ],
    } as unknown as GraphDocument;
    const layout = layoutPlate(twoSinks);
    expect(layout).not.toBeNull();
    const rank = new Map((layout?.nodes ?? []).map((node) => [node.name, node.rank]));
    expect(rank.get("left")).toBe(1);
    expect(rank.get("sink-left")).toBe(2);
    expect(rank.get("sink-right")).toBe(2);
    const order = layout?.order ?? [];
    expect(order.indexOf("sink-left")).toBeLessThan(order.indexOf("sink-right"));
  });
});

describe("channel return offsets", () => {
  const THREE_BACK = {
    name: "three-back",
    nodes: [
      { name: "t1", kind: "agent", position: 1, config: {} },
      { name: "t2", kind: "agent", position: 2, config: {} },
      { name: "t3", kind: "agent", position: 3, config: {} },
      { name: "hub", kind: "agent", position: 4, config: {} },
    ],
    edges: [
      { from_node: "t1", to_node: "t2", condition: "pass" },
      { from_node: "t2", to_node: "t3", condition: "pass" },
      { from_node: "t3", to_node: "hub", condition: "pass" },
      { from_node: "hub", to_node: "t1", condition: "fail" },
      { from_node: "hub", to_node: "t2", condition: "fail" },
      { from_node: "hub", to_node: "t3", condition: "fail" },
    ],
  } as unknown as GraphDocument;

  const TWO_INTO = {
    name: "two-into",
    nodes: [
      { name: "t1", kind: "agent", position: 1, config: {} },
      { name: "mid", kind: "agent", position: 2, config: {} },
      { name: "hub", kind: "agent", position: 3, config: {} },
    ],
    edges: [
      { from_node: "t1", to_node: "mid", condition: "pass" },
      { from_node: "mid", to_node: "hub", condition: "pass" },
      { from_node: "hub", to_node: "t1", condition: "fail" },
      { from_node: "mid", to_node: "t1", condition: "fail" },
    ],
  } as unknown as GraphDocument;

  /** The first endpoint of an edge path. */
  function startOf(d: string): [number, number] {
    const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
    return [nums[0] ?? Number.NaN, nums[1] ?? Number.NaN];
  }

  /** The last endpoint of an edge path. */
  function endOf(d: string): [number, number] {
    const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
    return [nums[nums.length - 2] ?? Number.NaN, nums[nums.length - 1] ?? Number.NaN];
  }

  interface Run {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }

  /** The straight axis-aligned runs of an orthogonal path: every L segment. */
  function runsOf(d: string): Run[] {
    const runs: Run[] = [];
    let pen: [number, number] | null = null;
    for (const match of d.matchAll(/([MLQ])([^MLQ]*)/g)) {
      const nums = (match[2] ?? "").trim().split(/[\s,]+/).filter((v) => v !== "").map(Number);
      if (match[1] === "M") {
        pen = [nums[0] ?? 0, nums[1] ?? 0];
      } else if (match[1] === "L") {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const next: [number, number] = [nums[i] ?? 0, nums[i + 1] ?? 0];
          if (pen !== null) {
            runs.push({ x0: pen[0], y0: pen[1], x1: next[0], y1: next[1] });
          }
          pen = next;
        }
      } else {
        pen = [nums[2] ?? 0, nums[3] ?? 0];
      }
    }
    return runs;
  }

  /** The length two straight runs share when they are collinear and overlap. */
  function sharedLength(a: Run, b: Run): number {
    if (a.x0 === a.x1 && b.x0 === b.x1 && a.x0 === b.x0) {
      const lo = Math.max(Math.min(a.y0, a.y1), Math.min(b.y0, b.y1));
      const hi = Math.min(Math.max(a.y0, a.y1), Math.max(b.y0, b.y1));
      return Math.max(0, hi - lo);
    }
    if (a.y0 === a.y1 && b.y0 === b.y1 && a.y0 === b.y0) {
      const lo = Math.max(Math.min(a.x0, a.x1), Math.min(b.x0, b.x1));
      const hi = Math.min(Math.max(a.x0, a.x1), Math.max(b.x0, b.x1));
      return Math.max(0, hi - lo);
    }
    return 0;
  }

  /** Every pair of edges sharing a unit with a common stretch of path. */
  function overlappingPairs(edges: Array<{ from: string; to: string; d: string }>): string[] {
    const bad: string[] = [];
    for (let i = 0; i < edges.length; i += 1) {
      for (let j = i + 1; j < edges.length; j += 1) {
        const a = edges[i];
        const b = edges[j];
        if (a === undefined || b === undefined) {
          continue;
        }
        if (a.from !== b.from && a.to !== b.to) {
          continue;
        }
        for (const runA of runsOf(a.d)) {
          for (const runB of runsOf(b.d)) {
            if (sharedLength(runA, runB) > 1e-9) {
              bad.push(`${a.from}→${a.to} and ${b.from}→${b.to}`);
            }
          }
        }
      }
    }
    return [...new Set(bad)];
  }

  it("a node with three return edges leaves at distinct offsets centred on the middle", () => {
    const layout = layoutPlate(THREE_BACK);
    expect(layout).not.toBeNull();
    const hub = layout?.nodes.find((node) => node.name === "hub");
    expect(hub).toBeDefined();
    const fails = (layout?.edges ?? []).filter((edge) => edge.cls === "fail" && edge.from === "hub");
    expect(fails).toHaveLength(3);
    const rank = new Map((layout?.nodes ?? []).map((node) => [node.name, node.rank]));
    const byTargetRank = [...fails].sort(
      (a, b) => (rank.get(a.to) ?? 0) - (rank.get(b.to) ?? 0),
    );
    const starts = byTargetRank.map((edge) => startOf(edge.d));
    const xs = starts.map(([x]) => x);
    expect(new Set(xs).size).toBe(3);
    // Ordered by the other end's rank so the paths fan out near the unit.
    expect(xs[0]).toBeLessThan(xs[1] ?? 0);
    expect(xs[1]).toBeLessThan(xs[2] ?? 0);
    // Spaced CHANNEL_DX apart and centred on the middle.
    expect((xs[1] ?? 0) - (xs[0] ?? 0)).toBeCloseTo(CHANNEL_DX, 5);
    expect((xs[2] ?? 0) - (xs[1] ?? 0)).toBeCloseTo(CHANNEL_DX, 5);
    expect(((xs[0] ?? 0) + (xs[2] ?? 0)) / 2).toBeCloseTo(hub?.x ?? 0, 5);
    // Each leg still emerges from under the painted unit shape.
    const { hw } = nodeBox(hub ?? { shape: "agent", w: 6, h: 6 });
    for (const [x] of starts) {
      expect(Math.abs(x - (hub?.x ?? 0))).toBeLessThan(hw);
    }
    expect(overlappingPairs(fails)).toEqual([]);
  });

  it("a node receiving two fail edges enters at distinct offsets centred on the middle", () => {
    const layout = layoutPlate(TWO_INTO);
    expect(layout).not.toBeNull();
    const target = layout?.nodes.find((node) => node.name === "t1");
    expect(target).toBeDefined();
    const fails = (layout?.edges ?? []).filter((edge) => edge.cls === "fail" && edge.to === "t1");
    expect(fails).toHaveLength(2);
    const rank = new Map((layout?.nodes ?? []).map((node) => [node.name, node.rank]));
    const bySourceRank = [...fails].sort(
      (a, b) => (rank.get(a.from) ?? 0) - (rank.get(b.from) ?? 0),
    );
    const ends = bySourceRank.map((edge) => endOf(edge.d));
    const xs = ends.map(([x]) => x);
    expect(new Set(xs).size).toBe(2);
    expect(xs[0]).toBeLessThan(xs[1] ?? 0);
    expect((xs[1] ?? 0) - (xs[0] ?? 0)).toBeCloseTo(CHANNEL_DX, 5);
    expect(((xs[0] ?? 0) + (xs[1] ?? 0)) / 2).toBeCloseTo(target?.x ?? 0, 5);
    const { hw } = nodeBox(target ?? { shape: "agent", w: 6, h: 6 });
    for (const [x] of ends) {
      expect(Math.abs(x - (target?.x ?? 0))).toBeLessThan(hw);
    }
    expect(overlappingPairs(fails)).toEqual([]);
  });

  it("the same document lays out the same channel paths", () => {
    for (const document of [THREE_BACK, TWO_INTO]) {
      const one = layoutPlate(document);
      const two = layoutPlate(document);
      expect(one?.edges.map((edge) => edge.d)).toEqual(two?.edges.map((edge) => edge.d));
    }
  });
});

describe("group header clipping", () => {
  it("keeps short text whole and clips text wider than the box with an ellipsis", () => {
    expect(clipGroupText("REVIEW", 20)).toBe("REVIEW");
    const long = "VERY-LONG-ENSEMBLE-TITLE-TEXT-BEYOND-LIMIT";
    const clipped = clipGroupText(long, 12);
    expect(clipped.endsWith("…")).toBe(true);
    expect(clipped.length).toBeLessThan(long.length);
    expect(clipped.length).toBe(Math.max(1, Math.floor(12 / GROUP_LABEL_CHAR)));
  });

  it("clips with an explicit char width through clipForChar", () => {
    expect(clipForChar("REVIEW", 20, 1)).toBe("REVIEW");
    expect(clipForChar("REVIEW", 4, 1)).toBe("REV…");
    expect(clipForChar("REVIEW", 20, GROUP_LABEL_CHAR)).toBe(clipGroupText("REVIEW", 20));
  });

  it("never stretches or squeezes ensemble names with textLength", () => {
    const svg = renderPlate(canopyBuilder as unknown as GraphDocument);
    expect(svg).not.toContain("textLength");
    expect(svg).not.toContain("lengthAdjust");
  });

  it("carries the full name and box width on the group title for the zoom refit", () => {
    const designer: GraphDocument = {
      name: "designer-tip",
      nodes: [],
      edges: [],
      ensembles: [
        {
          name: "Designer",
          kind: "parallel",
          min_pass: 1,
          members: [{ model: "a" }, { model: "b" }],
        },
      ],
    };
    const svg = renderPlate(designer);
    const titleMatch = /<text class="group-title"([^>]*)><title>([^<]+)<\/title>([^<]+)<\/text>/.exec(svg);
    expect(titleMatch).not.toBeNull();
    expect(titleMatch?.[2]).toBe("Designer · 1/2 members");
    expect(titleMatch?.[1]).toContain('data-full="DESIGNER"');
    expect(titleMatch?.[1]).toMatch(/data-w="[0-9.]+"/);
    expect(titleMatch?.[3]).toBe("DESIGNER");
  });

  it("sizes groupWidth from GROUP_LABEL_CHAR for header labels and adds a tooltip when clipped", () => {
    const title = "A".repeat(12);
    const subtitle = "PARALLEL · 1/2";
    const expected = Math.min(38, Math.max(18, subtitle.length * GROUP_LABEL_CHAR + GROUP_LABEL_PAD * 2));
    expect(groupWidth(title, subtitle, ["1·a"])).toBeCloseTo(expected, 5);

    const longEnsemble: GraphDocument = {
      name: "clipped-ensemble",
      nodes: [],
      edges: [],
      ensembles: [
        {
          name: "abcdefghijklmnopqrstuvwxyz",
          kind: "round_robin",
          min_pass: 1,
          members: Array.from({ length: 12 }, (_, i) => ({ model: `m${i}` })),
        },
      ],
    };
    const svg = renderPlate(longEnsemble);
    const titleMatch = /<text class="group-title"[^>]*><title>([^<]+)<\/title>([^<]+)<\/text>/.exec(svg);
    expect(titleMatch).not.toBeNull();
    expect(titleMatch?.[1]).toBe("abcdefghijklmnopqrstuvwxyz · 1/12 members");
    expect(titleMatch?.[2]?.endsWith("…")).toBe(true);
    const subMatch = /<text class="group-subtitle"[^>]*><title>([^<]+)<\/title>([^<]+)<\/text>/.exec(svg);
    expect(subMatch).not.toBeNull();
    expect(subMatch?.[1]).toBe("ROUND ROBIN · 12 members");
    expect(subMatch?.[2]?.endsWith("…")).toBe(true);
  });

  it("sizes long titles roomy on request while the default keeps its box", () => {
    const title = "IMPLEMENTER";
    const subtitle = "ROUND ROBIN · 4 members";
    const members = ["1", "2", "3", "4"];
    const plain = groupWidth(title, subtitle, members);
    // The subtitle already drives the default box; a short title moves nothing.
    expect(groupWidth("AUDITOR", subtitle, members)).toBe(plain);
    const roomy = groupWidth(title, subtitle, members, ROOMY_GROUP_SIZING);
    expect(roomy).toBeGreaterThan(plain);
    expect(roomy).toBeLessThanOrEqual(ROOMY_GROUP_SIZING.widthMax ?? 44);
    // An 11-char title at the small-mode floor fits roomy with room to spare.
    expect(roomy).toBeCloseTo(11 * 3.3 + GROUP_LABEL_PAD * 2, 9);
    expect(roomy - GROUP_LABEL_PAD * 2).toBeGreaterThan(title.length * 3.2);
    // ...but a 20-char title still clips with `…`, per the zoom.
    expect("A".repeat(20).length * 3.3 + GROUP_LABEL_PAD * 2).toBeGreaterThan(
      groupWidth("A".repeat(20), subtitle, members, ROOMY_GROUP_SIZING),
    );
  });
});
