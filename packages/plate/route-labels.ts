// SPDX-License-Identifier: Apache-2.0
/**
 * Route-label resolution and label-point placement for router edges.
 */
import { classOf, routeOf, type EdgeClass, type ParsedGraph } from "./document.js";
import { num, type Pt } from "./vocabulary.js";

/**
 * The route name labelling an edge leaving a router, or null: only a pass
 * edge from a router node whose condition names a route carries a label — a
 * route without a name, or a fail/error edge, shows none.
 */
export function routeLabelOf(
  parsed: ParsedGraph,
  from: string,
  to: string,
  cls: EdgeClass = "pass",
): string | null {
  if (cls !== "pass") {
    return null;
  }
  if (!parsed.nodes.some((node) => node.name === from && node.docKind === "router")) {
    return null;
  }
  const edge = parsed.edges.find(
    (candidate) =>
      candidate.from === from && candidate.to === to && classOf(candidate.condition) === "pass",
  );
  if (edge !== undefined) {
    return routeOf(edge.condition);
  }
  const ensemble = parsed.ensembles.find((candidate) => candidate.name === to);
  if (ensemble === undefined) {
    return null;
  }
  if (ensemble.entryFrom === from && classOf(ensemble.entryCondition) === "pass") {
    return routeOf(ensemble.entryCondition);
  }
  const extra = ensemble.extraEntries.find(
    (candidate) => candidate.from === from && classOf(candidate.condition) === "pass",
  );
  return extra === undefined ? null : routeOf(extra.condition);
}

/** How far a route label floats above its edge, in viewBox units. */
export const LABEL_LIFT = 1.6;

/**
 * A column edge's label point in design coordinates: the midpoint of its
 * endpoints — on the middle leg of an S-curve — or, along a channel, the
 * midpoint of the channel top.
 */
export function columnLabelOf(a: Pt, b: Pt, top: number | undefined, channel: boolean): Pt {
  const x = num((a.x + b.x) / 2);
  return channel && top !== undefined ? { x, y: num(top - LABEL_LIFT) } : { x, y: num((a.y + b.y) / 2 - LABEL_LIFT) };
}

/**
 * A lane edge's label point in design coordinates: the middle vertex of its
 * band route, raised above the line.
 */
export function laneLabelOf(points: Pt[]): Pt {
  const mid = points[Math.floor(points.length / 2)] ?? points[0] ?? { x: 0, y: 0 };
  return { x: num(mid.x), y: num(mid.y - LABEL_LIFT) };
}
