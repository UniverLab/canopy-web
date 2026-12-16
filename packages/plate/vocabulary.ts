// SPDX-License-Identifier: Apache-2.0
/**
 * The drawing vocabulary of the Canopy plates, copied from univerlab's
 * `src/lib/canopy-graph.ts` (the shared vocabulary of the Canopy page's
 * GraphMorph and its "Autonomous graph" section): the same node geometry,
 * the same palette and type sizes, the same edge style — so a node kind,
 * an edge or a colour means the same thing here as on univerlab.org.
 */

export type Kind = "chip" | "agent" | "check" | "gate" | "router" | "join" | "commit";

// Geometry of each node kind, as an interpolatable rect (viewBox units).
// A router is a diamond like a gate; a join is a rounded bar.
export const GEOM: Record<Kind, { w: number; h: number; rx: number; rot: number }> = {
  chip: { w: 10, h: 5.2, rx: 1, rot: 0 },
  agent: { w: 6, h: 6, rx: 3, rot: 0 },
  check: { w: 5.6, h: 5.6, rx: 0.7, rot: 0 },
  gate: { w: 5, h: 5, rx: 0.5, rot: 45 },
  router: { w: 5, h: 5, rx: 0.5, rot: 45 },
  join: { w: 6, h: 3, rx: 1.5, rot: 0 },
  commit: { w: 6.4, h: 6.4, rx: 3.2, rot: 0 },
};

// Colours and type sizes of the drawing (the hero's CSS carries the same values).
export const PALETTE = {
  chipFill: "#0c1416",
  gateFill: "#0c1416",
  gateStroke: "#e8f6f1",
  label: "#e8f6f1",
  deep: "#04110f",
  red: "#ff6b6b",
  token: "#cbfffc",
};
export const TYPE = {
  label: 2.3,
  labelDy: 6.4,
  chipLabelDy: 0.8,
  harness: 1.9,
  harnessDy: 8.9,
};

/**
 * Harness accent colours by platform stem, copied from univerlab
 * `src/views/experiments/Canopy.astro` (the hero morph's fallback accents):
 * agents take their harness colour, everything else the Canopy teal.
 */
export const HARNESS_COLORS: Record<string, string> = {
  claude: "#d97757",
  opencode: "#5c9cf5",
  codex: "#57c7c3",
  gemini: "#c09ee4",
  copilot: "#aa00aa",
  kiro: "#9d7cf5",
  mimo: "#fb8147",
  qwen: "#615ced",
  deepseek: "#4d6bfe",
  muse: "#e7b04b",
};

/**
 * The canonical harness stem of a platform or model string, or null when it
 * names nothing known. Matching is case-insensitive: an exact stem wins,
 * then a stem prefix (`claude-opus` rides `claude`, `mimocode` rides
 * `mimo`), then a stem named anywhere inside. Anything else is unknown.
 */
export function harnessStem(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.trim().toLowerCase();
  if (text === "") {
    return null;
  }
  const stems = Object.keys(HARNESS_COLORS);
  if (text in HARNESS_COLORS) {
    return text;
  }
  const prefixed = stems.find((stem) => text.startsWith(stem));
  if (prefixed !== undefined) {
    return prefixed;
  }
  return stems.find((stem) => text.includes(stem)) ?? null;
}

/** The accent colour of a harness stem, or null when it is unknown. */
export function harnessColor(stem: string | null): string | null {
  return stem === null ? null : (HARNESS_COLORS[stem] ?? null);
}

export interface Pt {
  x: number;
  y: number;
}

/** Round to two decimals so paths print stably. */
export function num(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Round every decimal in a path string: midpoints print without float noise. */
export function smooth(d: string): string {
  return d.replace(/-?\d+\.\d+/g, (match) => String(num(Number(match))));
}

/** The radius of every orthogonal edge corner, in plate units. */
export const CORNER_RADIUS = 0.8;

/**
 * An orthogonal polyline through the given points: consecutive duplicates
 * and collinear middles drop out, and each remaining interior vertex is cut
 * into a rounded corner of CORNER_RADIUS, drawn with Q. Axis-aligned runs
 * stay straight Ls; nothing else here draws a curve.
 */
export function orthogonalPath(points: Pt[]): string {
  const deduped: Pt[] = [];
  for (const point of points) {
    const last = deduped[deduped.length - 1];
    if (last === undefined || last.x !== point.x || last.y !== point.y) {
      deduped.push({ x: num(point.x), y: num(point.y) });
    }
  }
  const path: Pt[] = [];
  for (const point of deduped) {
    const count = path.length;
    const prev = path[count - 1];
    const before = path[count - 2];
    if (count >= 2 && before !== undefined && prev !== undefined) {
      const vertical = before.x === prev.x && prev.x === point.x;
      const horizontal = before.y === prev.y && prev.y === point.y;
      if (vertical || horizontal) {
        path.pop();
      }
    }
    path.push(point);
  }
  const first = path[0];
  const last = path[path.length - 1];
  if (first === undefined || last === undefined) {
    return "";
  }
  let d = `M${first.x} ${first.y}`;
  for (let index = 1; index < path.length - 1; index += 1) {
    const prev = path[index - 1] as Pt;
    const vertex = path[index] as Pt;
    const next = path[index + 1] as Pt;
    const inLen = Math.hypot(vertex.x - prev.x, vertex.y - prev.y);
    const outLen = Math.hypot(next.x - vertex.x, next.y - vertex.y);
    const cut = Math.min(CORNER_RADIUS, inLen / 2, outLen / 2);
    const near = {
      x: num(vertex.x - ((vertex.x - prev.x) / inLen) * cut),
      y: num(vertex.y - ((vertex.y - prev.y) / inLen) * cut),
    };
    const far = {
      x: num(vertex.x + ((next.x - vertex.x) / outLen) * cut),
      y: num(vertex.y + ((next.y - vertex.y) / outLen) * cut),
    };
    d += ` L${near.x} ${near.y} Q${vertex.x} ${vertex.y} ${far.x} ${far.y}`;
  }
  return `${d} L${last.x} ${last.y}`;
}

/**
 * Edge path between two border points: an orthogonal polyline. A forward
 * edge runs straight when both ends share the axis, else horizontal,
 * vertical, horizontal, with its bend at the midpoint of the gap. A failure
 * or forced channel leaves the top of its source, runs along a channel
 * above the flow at `rise`, and enters the top of its target. `lift` lowers
 * such a channel when no explicit `rise` is given, so two back-edges into
 * one node stay distinct (0 = the hero's drawing).
 */
export function edgePath(a: Pt, b: Pt, fail = false, lift = 0, forceArc = false, rise?: number): string {
  if (fail || forceArc) {
    const top = rise ?? Math.min(a.y, b.y) - 8 - Math.abs(a.x - b.x) * 0.1 - lift;
    return orthogonalPath([a, { x: a.x, y: top }, { x: b.x, y: top }, b]);
  }
  if (a.x === b.x || a.y === b.y) {
    return orthogonalPath([a, b]);
  }
  const mx = (a.x + b.x) / 2;
  return orthogonalPath([a, { x: mx, y: a.y }, { x: mx, y: b.y }, b]);
}

/** A node's drawn half extents: a rotated gate's bounding box is the wider one. */
export function nodeBox(node: { shape: Kind; w: number; h: number }): { hw: number; hh: number } {
  const rot = GEOM[node.shape].rot !== 0;
  return {
    hw: rot ? (node.w * Math.SQRT2) / 2 : node.w / 2,
    hh: rot ? (node.h * Math.SQRT2) / 2 : node.h / 2,
  };
}

/** Gap between an arrowhead tip and the target border, in plate units. */
export const ARROW_MARGIN = 0.8;

/**
 * Pull an edge endpoint back so an arrowhead tip lands on the target's
 * border instead of hiding under its shape. `half` is the target's
 * half-extent along the arrival `axis`, `arrive` the arrival direction
 * (+1/-1; null follows the endpoint delta), and `bias` a pre-applied
 * offset on that axis, subtracted from the pullback. Returns b unchanged
 * when the bias already covers the pullback or the endpoints overlap
 * with no room to shorten.
 */
export function shortenEdgeEnd(
  a: Pt,
  b: Pt,
  half: number,
  axis: "x" | "y",
  arrive: 1 | -1 | null,
  bias = 0,
  margin = ARROW_MARGIN,
): Pt {
  const pull = half + margin - bias;
  if (pull <= 0) {
    return b;
  }
  const delta = axis === "x" ? b.x - a.x : b.y - a.y;
  const dir = arrive ?? (delta === 0 ? 1 : Math.sign(delta));
  if (arrive === null && Math.abs(delta) < pull + 1.5) {
    return b;
  }
  return axis === "x" ? { x: b.x - dir * pull, y: b.y } : { x: b.x, y: b.y - dir * pull };
}
