// SPDX-License-Identifier: Apache-2.0
/**
 * The plate's walk generator: the edges one animated walk rides, decided
 * by an injected `random()` — the layout turns the steps into paths, the
 * tests into plain arrays, and neither needs a DOM.
 *
 * A walk starts at the entry and steps along each unit's first outgoing
 * pass edge in document order, exactly like the token's happy path. At a
 * unit carrying an outgoing fail edge — a node's `fail` edge or an
 * ensemble's `on_fail_to` exit — the walk first draws `random()`: below
 * FAIL_CHANCE it rides a fail edge instead (uniformly, when several),
 * but only when the landing can return to the main flow, looping back
 * along the red channel before the unit finally gets through. Fail edges
 * into terminal units are never ridden: the dot stays on the happy path.
 * One walk rides at most FAIL_CAP fail edges; after the third every unit
 * passes, so every walk reaches the end and the animation restarts.
 *
 * A fail landing clears the visited set: the loop-back walks familiar
 * ground on purpose, and the pass steps after it may not dead-end on a
 * revisit — the seen-break guards each pass segment alone, so termination
 * never depends on the draws. Everything here is pure and total: the
 * default random fails nothing, and the walk it returns is the happy path
 * the plate drew before, step for step.
 */
import { classOf, isRankCondition, type ParsedGraph } from "./document.js";
import { num, smooth, type Pt } from "./vocabulary.js";

/** The chance a fail-carrying unit takes a fail edge on any one step. */
export const FAIL_CHANCE = 0.2;

/** The most fail edges one walk rides; after the third every unit passes. */
export const FAIL_CAP = 3;

/** Nominal seconds one leg of the walk takes, fail or pass alike. */
export const STEP_SECONDS = 0.9;

/** One walk step: the unit it leaves, the unit it reaches, whether it rode a fail edge. */
export interface WalkStep {
  from: string;
  to: string;
  fail: boolean;
}

/** The draw that never fails a unit: the happy path, the plates' byte-identical default. */
export const happyRandom = (): number => 1;

/** mulberry32: a tiny seeded PRNG — the same seed replays the same walk. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The unit id of a wiring name: nodes plain, ensembles prefixed — null when it names neither. */
function unitOf(parsed: ParsedGraph, name: string | null): string | null {
  if (name === null) {
    return null;
  }
  if (parsed.nodes.some((node) => node.name === name)) {
    return name;
  }
  if (
    name.startsWith("ensemble:") &&
    parsed.ensembles.some((ensemble) => ensemble.name === name.slice("ensemble:".length))
  ) {
    return name;
  }
  return null;
}

/** A unit's drawn name: ensembles lose the `ensemble:` prefix, as the plate labels them. */
function drawnName(id: string): string {
  return id.startsWith("ensemble:") ? id.slice("ensemble:".length) : id;
}

/** Every unit a plate draws: the nodes and the ensembles, by drawn name. */
export function walkUnits(parsed: ParsedGraph): Set<string> {
  return new Set([
    ...parsed.nodes.map((node) => node.name),
    ...parsed.ensembles.map((ensemble) => ensemble.name),
  ]);
}

/**
 * Whether a fail landing can return to the main flow: true when the
 * destination itself is on it, or the pass chain from it reaches the
 * flow before a revisit or a dead end. Cycles and terminal units fail.
 */
export function canReturnToFlow(
  pass: ReadonlyMap<string, string>,
  flow: ReadonlySet<string>,
  destination: string,
): boolean {
  const seen = new Set<string>();
  let current: string | undefined = destination;
  while (current !== undefined && !seen.has(current)) {
    if (flow.has(current)) {
      return true;
    }
    seen.add(current);
    current = pass.get(current);
  }
  return false;
}

/** The main flow: the pass chain from the entry, bounded by a revisit. */
function mainFlowOf(pass: ReadonlyMap<string, string>, entry: string | null): Set<string> {
  const flow = new Set<string>();
  let current: string | null | undefined = entry;
  while (current !== null && current !== undefined && !flow.has(current)) {
    flow.add(current);
    current = pass.get(current) ?? null;
  }
  return flow;
}

/**
 * Each unit's outgoing edges for the walk: its first pass edge in
 * document order — node pass/always/route edges, an ensemble's entry and
 * `on_pass_to` exits, the happy path exactly — and its fail edges in
 * document order — node `fail` edges and `on_fail_to` exits whose target
 * is drawn. Keys and targets carry drawn names.
 */
function outgoing(parsed: ParsedGraph, drawn: ReadonlySet<string>): {
  pass: Map<string, string>;
  fail: Map<string, string[]>;
} {
  const nodeNames = new Set(parsed.nodes.map((node) => node.name));
  const pass = new Map<string, string>();
  const fail = new Map<string, string[]>();
  const addFail = (from: string, to: string): void => {
    fail.set(from, [...(fail.get(from) ?? []), to]);
  };
  const passTarget = (target: string | null): string | null => {
    const id = unitOf(parsed, target);
    if (id === null) {
      return null;
    }
    const name = drawnName(id);
    return drawn.has(name) ? name : null;
  };
  for (const edge of parsed.edges) {
    const from = unitOf(parsed, edge.from);
    const to = unitOf(parsed, edge.to);
    if (from === null || to === null) {
      continue;
    }
    if (classOf(edge.condition) === "fail") {
      if (from !== to && drawn.has(drawnName(to))) {
        addFail(drawnName(from), drawnName(to));
      }
    } else if (
      isRankCondition(edge.condition) &&
      !pass.has(edge.from) &&
      nodeNames.has(edge.from) &&
      nodeNames.has(edge.to)
    ) {
      pass.set(edge.from, edge.to);
    }
  }
  for (const ensemble of parsed.ensembles) {
    const entryId = passTarget(ensemble.entryFrom);
    if (
      entryId !== null &&
      entryId !== ensemble.name &&
      !pass.has(entryId) &&
      isRankCondition(ensemble.entryCondition)
    ) {
      pass.set(entryId, ensemble.name);
    }
    const passId = passTarget(ensemble.onPassTo);
    if (passId !== null && passId !== ensemble.name) {
      pass.set(ensemble.name, passId);
    }
    const onFail = unitOf(parsed, ensemble.onFailTo);
    if (onFail !== null && onFail !== `ensemble:${ensemble.name}` && drawn.has(drawnName(onFail))) {
      addFail(ensemble.name, drawnName(onFail));
    }
  }
  return { pass, fail };
}

/**
 * One walk of the graph: from the entry, each unit's pass edge, with one
 * draw at every unit whose fail edges can return to the main flow while
 * the walk still has fail edges left to spend — below FAIL_CHANCE it
 * rides one instead. A fail landing clears the visited set, so the
 * loop-back re-walks ground and still gets through; a pass landing stops
 * the walk at a revisit, which bounds every segment. Fail edges into
 * terminal units are never ridden and consume no draw. Empty without a
 * drawn entry.
 */
export function generateWalk(
  parsed: ParsedGraph,
  entry: string | null,
  drawn: ReadonlySet<string>,
  random: () => number,
): WalkStep[] {
  if (entry === null || !drawn.has(entry)) {
    return [];
  }
  const { pass, fail } = outgoing(parsed, drawn);
  const flow = mainFlowOf(pass, entry);
  const steps: WalkStep[] = [];
  const seen = new Set<string>([entry]);
  let current = entry;
  let fails = 0;
  for (;;) {
    const targets =
      fails < FAIL_CAP ? (fail.get(current) ?? []).filter((to) => canReturnToFlow(pass, flow, to)) : [];
    if (targets.length > 0 && random() < FAIL_CHANCE) {
      const pick =
        targets.length > 1 ? Math.min(targets.length - 1, Math.floor(random() * targets.length)) : 0;
      const to = targets[pick] ?? current;
      steps.push({ from: current, to, fail: true });
      fails += 1;
      seen.clear();
      seen.add(to);
      current = to;
      continue;
    }
    const next = pass.get(current) ?? null;
    if (next === null || !drawn.has(next) || seen.has(next)) {
      break;
    }
    steps.push({ from: current, to: next, fail: false });
    seen.add(next);
    current = next;
  }
  return steps;
}

/**
 * One drawn fail edge the walk rode, and the legs — zero-based indices
 * into the walk — it rode them on: the renderer lights these.
 */
export interface WalkFail {
  from: string;
  to: string;
  legs: number[];
}

/** One normalized `[start, end]` window on the walk's `[0, 1]` timeline. */
export interface LitInterval {
  start: number;
  end: number;
}

/** Per-unit and per-edge lit intervals along one walk's normalized timeline. */
export interface WalkTimeline {
  units: Map<string, LitInterval[]>;
  edges: Map<string, LitInterval[]>;
}

/** Axis-aligned unit extent in shifted viewBox coordinates. */
export interface UnitExtent {
  x: number;
  y: number;
  hw: number;
  hh: number;
}

/** The start point of a placed edge path: its leading M coordinates. */
function pathStart(d: string): Pt | null {
  const match = /^M(-?[\d.]+)[ ,](-?[\d.]+)/.exec(d);
  return match === null ? null : { x: Number(match[1]), y: Number(match[2]) };
}

/** The end point of a placed edge path: its last two coordinates. */
function pathEnd(d: string): Pt | null {
  const nums = d.match(/-?[\d.]+/g);
  if (nums === null || nums.length < 4) {
    return null;
  }
  return { x: Number(nums[nums.length - 2]), y: Number(nums[nums.length - 1]) };
}

interface BuiltLeg {
  step: WalkStep;
  index: number;
  d: string;
  penBefore: Pt | null;
  hasEdge: boolean;
}

/** Build the per-step SVG path fragments shared by `plateWalk` and `walkTimeline`. */
function buildLegs(
  steps: WalkStep[],
  centres: Map<string, Pt>,
  edgeOf: (step: WalkStep) => string | null,
): BuiltLeg[] {
  const legs: BuiltLeg[] = [];
  let pen: Pt | null = null;
  for (const [index, step] of steps.entries()) {
    const d = edgeOf(step);
    if (d !== null) {
      const start = pathStart(d);
      const end = pathEnd(d);
      if (start === null || end === null) {
        break;
      }
      legs.push({
        step,
        index,
        d:
          pen === null
            ? d
            : `L${num(start.x)} ${num(start.y)}${d.replace(/^M-?[\d.]+[ ,]-?[\d.]+/, "")}`,
        penBefore: pen,
        hasEdge: true,
      });
      pen = end;
    } else {
      const b = centres.get(step.to);
      if (b === undefined) {
        break;
      }
      if (pen === null) {
        const a = centres.get(step.from);
        if (a === undefined) {
          break;
        }
        legs.push({
          step,
          index,
          d: `M${num(a.x)} ${num(a.y)}L${num(b.x)} ${num(b.y)}`,
          penBefore: null,
          hasEdge: false,
        });
      } else {
        legs.push({
          step,
          index,
          d: `L${num(b.x)} ${num(b.y)}`,
          penBefore: pen,
          hasEdge: false,
        });
      }
      pen = b;
    }
  }
  return legs;
}

type PathSeg =
  | { kind: "L"; p0: Pt; p1: Pt; len: number }
  | { kind: "Q"; p0: Pt; p1: Pt; p2: Pt; len: number };

const GL5_R1 = Math.sqrt(5 - 2 * Math.sqrt(10 / 7)) / 3;
const GL5_R2 = Math.sqrt(5 + 2 * Math.sqrt(10 / 7)) / 3;
const GL5_W0 = 128 / 225;
const GL5_W1 = (322 + 13 * Math.sqrt(70)) / 900;
const GL5_W2 = (322 - 13 * Math.sqrt(70)) / 900;
const GL5_NODES: ReadonlyArray<readonly [number, number]> = [
  [0, GL5_W0],
  [-GL5_R1, GL5_W1],
  [GL5_R1, GL5_W1],
  [-GL5_R2, GL5_W2],
  [GL5_R2, GL5_W2],
];

function evalQ(p0: Pt, p1: Pt, p2: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

function quadSpeed(p0: Pt, p1: Pt, p2: Pt, t: number): number {
  const u = 1 - t;
  const dx = 2 * (u * (p1.x - p0.x) + t * (p2.x - p1.x));
  const dy = 2 * (u * (p1.y - p0.y) + t * (p2.y - p1.y));
  return Math.hypot(dx, dy);
}

/** Arc length of quadratic Bézier `(p0, p1, p2)` over `[a, b]` via 5-point Gauss-Legendre. */
function quadArcLen(p0: Pt, p1: Pt, p2: Pt, a = 0, b = 1): number {
  if (b <= a) {
    return 0;
  }
  const half = (b - a) / 2;
  const mid = (a + b) / 2;
  let sum = 0;
  for (const [x, w] of GL5_NODES) {
    sum += w * quadSpeed(p0, p1, p2, mid + half * x);
  }
  return half * sum;
}

function parseLegSegments(d: string, penBefore: Pt | null): PathSeg[] {
  const segs: PathSeg[] = [];
  let cursor: Pt = penBefore ?? { x: 0, y: 0 };
  for (const part of d.matchAll(/([MLHVQ])([^MLHVQ]*)/g)) {
    const cmd = part[1];
    const nums = (part[2] ?? "").match(/-?[\d.]+/g)?.map(Number) ?? [];
    if (cmd === "M") {
      for (let i = 0; i + 1 < nums.length; i += 2) {
        const next = { x: nums[i] as number, y: nums[i + 1] as number };
        if (i > 0) {
          segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next.x - cursor.x, next.y - cursor.y) });
        }
        cursor = next;
      }
    } else if (cmd === "L") {
      for (let i = 0; i + 1 < nums.length; i += 2) {
        const next = { x: nums[i] as number, y: nums[i + 1] as number };
        segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next.x - cursor.x, next.y - cursor.y) });
        cursor = next;
      }
    } else if (cmd === "H") {
      for (const x of nums) {
        const next = { x, y: cursor.y };
        segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next.x - cursor.x, next.y - cursor.y) });
        cursor = next;
      }
    } else if (cmd === "V") {
      for (const y of nums) {
        const next = { x: cursor.x, y };
        segs.push({ kind: "L", p0: cursor, p1: next, len: Math.hypot(next.x - cursor.x, next.y - cursor.y) });
        cursor = next;
      }
    } else if (cmd === "Q") {
      for (let i = 0; i + 3 < nums.length; i += 4) {
        const p1 = { x: nums[i] as number, y: nums[i + 1] as number };
        const p2 = { x: nums[i + 2] as number, y: nums[i + 3] as number };
        segs.push({ kind: "Q", p0: cursor, p1, p2, len: quadArcLen(cursor, p1, p2) });
        cursor = p2;
      }
    }
  }
  return segs;
}

function inBox(p: Pt, box: UnitExtent): boolean {
  return (
    p.x >= box.x - box.hw &&
    p.x <= box.x + box.hw &&
    p.y >= box.y - box.hh &&
    p.y <= box.y + box.hh
  );
}

/** Liang-Barsky clip of segment `(p0, p1)` against `[x ± hw, y ± hh]`. */
function clipLineExit(p0: Pt, p1: Pt, box: UnitExtent): { t0: number; t1: number } | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  let t0 = 0;
  let t1 = 1;
  const checks: ReadonlyArray<readonly [number, number]> = [
    [-dx, p0.x - (box.x - box.hw)],
    [dx, box.x + box.hw - p0.x],
    [-dy, p0.y - (box.y - box.hh)],
    [dy, box.y + box.hh - p0.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) {
        return null;
      }
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) {
          return null;
        }
        if (r > t0) {
          t0 = r;
        }
      } else {
        if (r < t0) {
          return null;
        }
        if (r < t1) {
          t1 = r;
        }
      }
    }
  }
  return t0 <= t1 ? { t0, t1 } : null;
}

/** Distance along `segs` from the start until the path exits `box`. */
function exitDist(segs: ReadonlyArray<PathSeg>, box: UnitExtent | undefined): number {
  if (box === undefined || segs.length === 0) {
    return 0;
  }
  let acc = 0;
  for (const seg of segs) {
    if (seg.kind === "L") {
      const clip = clipLineExit(seg.p0, seg.p1, box);
      if (clip === null || clip.t0 > 0) {
        return acc;
      }
      if (clip.t1 < 1) {
        return acc + clip.t1 * seg.len;
      }
      acc += seg.len;
    } else {
      if (!inBox(seg.p0, box)) {
        return acc;
      }
      if (inBox(seg.p2, box)) {
        acc += seg.len;
        continue;
      }
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 40; i += 1) {
        const mid = (lo + hi) / 2;
        if (inBox(evalQ(seg.p0, seg.p1, seg.p2, mid), box)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return acc + quadArcLen(seg.p0, seg.p1, seg.p2, 0, (lo + hi) / 2);
    }
  }
  return acc;
}

function reverseSegs(segs: ReadonlyArray<PathSeg>): PathSeg[] {
  const out: PathSeg[] = [];
  for (let i = segs.length - 1; i >= 0; i -= 1) {
    const seg = segs[i] as PathSeg;
    out.push(
      seg.kind === "L"
        ? { kind: "L", p0: seg.p1, p1: seg.p0, len: seg.len }
        : { kind: "Q", p0: seg.p2, p1: seg.p1, p2: seg.p0, len: seg.len },
    );
  }
  return out;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function pushInterval(map: Map<string, LitInterval[]>, key: string, start: number, end: number): void {
  if (end <= start) {
    return;
  }
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [{ start, end }]);
    return;
  }
  const prev = list[list.length - 1];
  if (prev !== undefined && start <= prev.end) {
    prev.end = Math.max(prev.end, end);
  } else {
    list.push({ start, end });
  }
}

/**
 * Derive the normalized `[0, 1]` lit intervals for every visited unit and
 * every ridden edge from the exact arc-length timeline that drives `<animateMotion>`.
 */
export function walkTimeline(
  steps: WalkStep[],
  centres: Map<string, Pt>,
  extent: ReadonlyMap<string, UnitExtent>,
  edgeOf: (step: WalkStep) => string | null,
): WalkTimeline {
  const units = new Map<string, LitInterval[]>();
  const edges = new Map<string, LitInterval[]>();
  const built = buildLegs(steps, centres, edgeOf);
  if (built.length === 0) {
    return { units, edges };
  }
  const measured = built.map((leg) => {
    const segs = parseLegSegments(leg.d, leg.penBefore);
    const len = segs.reduce((sum, seg) => sum + seg.len, 0);
    const rawExit = exitDist(segs, extent.get(leg.step.from));
    const rawFromEnd = exitDist(reverseSegs(segs), extent.get(leg.step.to));
    const exit = Math.max(0, Math.min(rawExit, len));
    const enter = Math.max(exit, Math.min(len - rawFromEnd, len));
    return { leg, len, exit, enter };
  });
  const totalLen = measured.reduce((sum, item) => sum + item.len, 0);
  if (totalLen <= 0) {
    return { units, edges };
  }
  const scale = (dist: number): number =>
    dist <= 0 ? 0 : dist >= totalLen ? 1 : round4(dist / totalLen);
  let cursor = 0;
  for (const [index, { leg, len, exit, enter }] of measured.entries()) {
    const legStart = cursor;
    const legEnd = index === measured.length - 1 ? totalLen : cursor + len;
    const tStart = scale(legStart);
    const tExit = scale(legStart + exit);
    const tEnter = scale(legStart + enter);
    const tEnd = scale(legEnd);
    pushInterval(units, leg.step.from, tStart, tExit);
    if (leg.hasEdge) {
      const cls = leg.step.fail ? "fail" : "pass";
      pushInterval(edges, `${cls}:${leg.step.from}→${leg.step.to}`, tExit, tEnter);
    }
    pushInterval(units, leg.step.to, tEnter, tEnd);
    cursor = legEnd;
  }
  return { units, edges };
}

/**
 * The token's path over the walk's steps: one leg per step along the placed
 * edge whose from and to match, at STEP_SECONDS a leg — fail legs alike,
 * at the same speed as pass ones. Consecutive legs join with a straight L
 * through the unit between them, so the walk lies on the drawn edges. A
 * step with no placed edge — one drawn only as a mark or a bus — goes
 * straight from the previous point to the unit's centre. Each ridden fail
 * edge is reported back with the legs it carried, so the renderer can light
 * it. Null when the walk has no legs.
 */
export function plateWalk(
  steps: WalkStep[],
  centres: Map<string, Pt>,
  edgeOf: (step: WalkStep) => string | null,
): { walk: string | null; seconds: number; fails: WalkFail[] } {
  const legs = buildLegs(steps, centres, edgeOf);
  if (legs.length === 0) {
    return { walk: null, seconds: 0, fails: [] };
  }
  const fails = new Map<string, WalkFail>();
  for (const leg of legs) {
    if (leg.step.fail) {
      const key = `${leg.step.from}→${leg.step.to}`;
      const ridden = fails.get(key) ?? { from: leg.step.from, to: leg.step.to, legs: [] };
      ridden.legs.push(leg.index);
      fails.set(key, ridden);
    }
  }
  return {
    walk: smooth(legs.map((leg) => leg.d).join("")),
    seconds: num(legs.length * STEP_SECONDS),
    fails: [...fails.values()],
  };
}

