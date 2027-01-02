// SPDX-License-Identifier: Apache-2.0
/**
 * The plate renderer: a laid-out graph becomes one self-contained `<svg>`
 * in the Canopy vocabulary — node kinds as shapes, pass edges as teal
 * orthogonal lines, fail edges as red dashed channels above the row, ensembles as
 * dashed group outlines, the infra node in a lower lane, and a walking
 * token along the main pass chain that may ride a red fail edge back
 * before getting through.
 *
 * Node colours follow univerlab's GraphMorph: the shape fills with its
 * harness colour at 22% over the deep (`--nc`, the Canopy teal when the
 * harness is unknown), chips stay dark with a dim stroke, checks, gates,
 * routers and joins dark with a pale stroke, commits filled teal. A node
 * or member with a
 * known platform or model family carries its harness stem under its label
 * and its `--nc` accent; unknown harnesses draw no label. Nothing in the
 * plate ever fills white.
 *
 * The svg carries its own `<style>`: colours come from the look kit tokens
 * (`--canopy`, `--ink-dim`, `--font-mono`) when the kit is present and fall
 * back to the Canopy values otherwise; the fail red stays `#ff6b6b`, and an
 * error edge draws in the attention amber — never `currentColor`, which on
 * a page reads as the teal of the flow. The token is a declarative SMIL
 * animation hidden under `prefers-reduced-motion`, so the static drawing is
 * complete without motion and without any script.
 */
import { type GraphDocument, type NodeDocument } from "./document.js";
import {
  MEMBER_GEOM,
  PLATE_SCALE,
  layoutPlate,
  plateLabel,
  type PlacedEdge,
  type PlacedGroup,
  type PlacedMember,
  type PlacedNode,
  type PlateLayout,
  type PlateLayoutOptions,
} from "./layout.js";
import { GEOM, TYPE, harnessColor } from "./vocabulary.js";
import { GROUP_LABEL_CHAR, GROUP_LABEL_PAD, clipGroupText } from "./units.js";
import { happyRandom, type LitInterval } from "./walk.js";
import { isArray, isNumber, isRecord, isString } from "./guards.js";
import { markerCss, markerDefs, markerId } from "./markers.js";

/** A node or ensemble member's run state, as the live overlay carries it. */
export type PlateNodeState = "running" | "pass" | "fail";

/**
 * The live overlay: each key is a node name, or an ensemble member's drawn
 * label (or `<ensemble>#<i>`, i from 1) — members are keyed the same way
 * nodes are. `current` names the unit the walking token stops on; a current
 * with no entry of its own reads as running.
 */
export interface PlateState {
  nodes: Record<string, PlateNodeState>;
  current?: string;
}

/** The `<title>` word of each state: the palette alone is too close to tell. */
const STATE_WORD: Record<PlateNodeState, string> = {
  running: "running",
  pass: "passed",
  fail: "failed",
};

/** One drawn unit's overlay: its state, and whether it is lit right now. */
interface Mark {
  status: PlateNodeState;
  lit: boolean;
}

/** The state of a key, honouring `current` as an implied running state. */
function statusOf(state: PlateState, key: string): PlateNodeState | null {
  const status = state.nodes[key];
  if (status === "running" || status === "pass" || status === "fail") {
    return status;
  }
  return key === state.current ? "running" : null;
}

/** The overlay of a unit keyed by the given names, or null without one. */
function markOf(state: PlateState | undefined, keys: string[]): Mark | null {
  if (state === undefined) {
    return null;
  }
  for (const key of keys) {
    const status = statusOf(state, key);
    if (status !== null) {
      return { status, lit: status === "running" };
    }
  }
  return null;
}

/** Baseline of a member's harness line under its chip (viewBox units). */
const MEMBER_HARNESS_DY = 3.4;

/** Escape text for svg content and attribute values alike. */
function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function groupTitleY(group: { y: number; h: number }): number {
  return group.y - group.h / 2 + 3.4;
}

function groupSubtitleY(group: { y: number; h: number }): number {
  return group.y - group.h / 2 + 5.8;
}

function groupLabelX(group: { x: number; w: number }): number {
  return group.x - group.w / 2 + GROUP_LABEL_PAD;
}

function renderGroupLabel(
  cls: string,
  x: number,
  y: number,
  text: string,
  maxWidth: number,
  full: string = text,
  tooltip: string | null = null,
  lockWidth: boolean = false,
): string {
  const shown = clipGroupText(text, maxWidth);
  const tip = tooltip ?? (shown === full ? "" : full);
  const title = tip === "" ? "" : `<title>${escape(tip)}</title>`;
  // The computer layout may enlarge the title past its drawn metrics (see
  // home-desktop.css): lock its footprint to the layout's own advance
  // model, inside maxWidth, so a taller title never leaves its box.
  const fit = lockWidth
    ? ` textLength="${num2(Math.min(shown.length * GROUP_LABEL_CHAR, maxWidth))}" lengthAdjust="spacingAndGlyphs"`
    : "";
  return `<text class="${cls}" x="${x}" y="${y}"${fit}>${title}${escape(shown)}</text>`;
}

/**
 * The svg's own stylesheet. Node fills follow the Canopy page's GraphMorph:
 * the harness accent at 22% over the deep, chips/checks/gates dark, commits
 * filled teal. Kind rules come after the base node rule so they win the
 * specificity tie. Error edges and their marks carry the attention amber,
 * buses draw a touch heavier than the edges they replace, and the `✓ done`
 * terminal keeps the flow's teal. The marker rules carry the plate's own id
 * prefix, so this style never paints another plate's arrowheads.
 */
function plateStyle(prefix: string): string {
  return (
    `.plate-svg text{font-family:var(--font-mono,'Sometype Mono',ui-monospace,Menlo,monospace)}` +
    `.plate-svg .edge{fill:none;stroke:var(--canopy,#00a9a0);stroke-width:.45;opacity:.85}` +
    `.plate-svg .edge.fail{stroke:#ff6b6b;stroke-dasharray:1.4 1.1;opacity:.7}` +
    `.plate-svg .edge.error{stroke:var(--attention,#ffb454);stroke-width:.3;stroke-dasharray:.4 .8;opacity:.55}` +
    `.plate-svg .edge.bus{stroke-width:.5;opacity:.85}` +
    `.plate-svg .edge.order{stroke:currentColor;stroke-width:.3;stroke-dasharray:.5 1.1;stroke-linecap:round;opacity:.9}` +
    markerCss(".plate-svg", prefix, {
      pass: "fill:var(--canopy,#00a9a0);fill-opacity:.85",
      fail: "fill:#ff6b6b;fill-opacity:.7",
      error: "fill:var(--attention,#ffb454);fill-opacity:.7",
    }) +
    `.plate-svg .node .shape{fill:color-mix(in srgb, var(--nc, var(--canopy, #00a9a0)) 22%, #04110f);stroke:var(--nc, var(--canopy, #00a9a0));stroke-width:.45}` +
    `.plate-svg .shape-chip .shape{fill:#0c1416;stroke:var(--ink-dim,#9a9890)}` +
    `.plate-svg .shape-check .shape,.plate-svg .shape-gate .shape,.plate-svg .shape-router .shape,.plate-svg .shape-join .shape{fill:#0c1416;stroke:#e8f6f1}` +
    `.plate-svg .shape-mark{fill:none;stroke:#e8f6f1;stroke-width:.4;stroke-linecap:round}` +
    `.plate-svg .shape-commit .shape{fill:color-mix(in srgb, var(--canopy, #00a9a0) 35%, #04110f);stroke:var(--canopy,#00a9a0)}` +
    `.plate-svg .label{font-size:2.3px;fill:#e8f6f1}` +
    `.plate-svg .harness{font-size:1.9px;fill:var(--nc, var(--canopy, #00a9a0));opacity:.9}` +
    `.plate-svg .group-box{fill:#04110f;stroke:var(--canopy,#00a9a0);stroke-width:.3;stroke-dasharray:1.2 .9;opacity:.8}` +
    `.plate-svg .group-title{font-size:2.3px;fill:var(--canopy,#00a9a0);letter-spacing:.14em;text-transform:uppercase}` +
    `.plate-svg .group-subtitle{font-size:1.9px;fill:var(--canopy,#00a9a0);letter-spacing:.14em;text-transform:uppercase}` +
    `.plate-svg .member-shape{fill:color-mix(in srgb, var(--nc, var(--canopy, #00a9a0)) 22%, #04110f);stroke:var(--nc, var(--canopy, #00a9a0));stroke-width:.3}` +
    `.plate-svg .member-label{font-size:1.9px;fill:#e8f6f1;text-anchor:middle}` +
    `.plate-svg .mark-error{fill:var(--attention,#ffb454);font-size:2.6px;text-anchor:middle}` +
    `.plate-svg .mark-fail{fill:none;stroke:#ff6b6b;stroke-width:.5;stroke-dasharray:.6 .5}` +
    `.plate-svg .done{font-size:2px;fill:var(--canopy,#00a9a0);letter-spacing:.04em}` +
    `.plate-svg .token{fill:var(--canopy,#00a9a0)}` +
    `@media (prefers-reduced-motion:reduce){.plate-svg .token{display:none}}`
  );
}

/**
 * The overlay's own rules, appended to the svg's stylesheet only when a
 * state is passed: without one the drawing stays byte-identical to the
 * stateless plate. The ring pulses through a CSS animation, which
 * `prefers-reduced-motion` turns into a static ring; the badges and the
 * fail stroke carry no motion at all.
 */
function stateStyle(): string {
  return (
    `.plate-svg .state-ring{fill:none;stroke:var(--canopy,#00a9a0);stroke-width:.7;opacity:.9;` +
    `animation:plate-ring-pulse 1.6s ease-in-out infinite}` +
    `@keyframes plate-ring-pulse{0%,100%{opacity:1}50%{opacity:.3}}` +
    `@media (prefers-reduced-motion:reduce){.plate-svg .state-ring{animation:none}}` +
    `.plate-svg .unit-lit{fill:var(--canopy,#00a9a0);fill-opacity:.18;stroke:var(--canopy,#00a9a0);stroke-width:.7}` +
    `.plate-svg .state-fail .shape,.plate-svg .state-fail .member-shape{stroke:#ff6b6b}` +
    `.plate-svg .state-badge-bg{fill:#04110f;stroke:none;opacity:.9}` +
    `.plate-svg .state-badge-mark{fill:none;stroke-width:.9;stroke-linecap:round;stroke-linejoin:round}` +
    `.plate-svg .state-pass .state-badge-mark{stroke:var(--canopy,#00a9a0)}` +
    `.plate-svg .state-fail .state-badge-mark{stroke:#ff6b6b}`
  );
}

/**
 * The walk's lighting rules, appended only when the walk lights units or
 * edges: lit pass edges glow teal, lit fail edges keep the red dash at a
 * thicker stroke, lit units copy the unit shape, and
 * `prefers-reduced-motion` hides them whole — SMIL ignores media queries,
 * so hiding the twins keeps the resting plate static under reduce.
 */
function litStyle(): string {
  return (
    `.plate-svg .edge-lit{fill:none;stroke:var(--canopy,#00a9a0);stroke-width:.8}` +
    `.plate-svg .edge-lit.fail{stroke:#ff6b6b;stroke-dasharray:1.4 1.1}` +
    `.plate-svg .unit-lit{fill:var(--canopy,#00a9a0);fill-opacity:.18;stroke:var(--canopy,#00a9a0);stroke-width:.7}` +
    `@media (prefers-reduced-motion:reduce){.plate-svg .edge-lit{display:none}}` +
    `@media (prefers-reduced-motion:reduce){.plate-svg .unit-lit{display:none}}`
  );
}

const EDGE_ORDER = { error: 0, order: 1, pass: 2, fail: 3 } as const;

/**
 * The discrete SMIL timing over a walk: strictly increasing `keyTimes` from
 * `0` to `1` and discrete `0`/`1` `values` ending `0`, lighting the twin
 * exactly during each normalized `[start, end]` interval.
 */
function litTiming(intervals: ReadonlyArray<LitInterval>): { values: string; keyTimes: string } {
  const times: number[] = [];
  const vals: string[] = [];
  const push = (t: number, v: string): void => {
    const last = times[times.length - 1];
    if (last === t) {
      vals[vals.length - 1] = v;
    } else {
      times.push(t);
      vals.push(v);
    }
  };
  push(0, "0");
  for (const interval of intervals) {
    if (interval.end <= interval.start) {
      continue;
    }
    push(interval.start, "1");
    push(interval.end, "0");
  }
  push(1, "0");
  return { values: vals.join(";"), keyTimes: times.join(";") };
}

/**
 * The lit twin of an edge the walk rode: the same path a touch brighter
 * and thicker, carrying a discrete SMIL opacity animation that lights it
 * only while the dot is on the edge outside its two units' extents.
 */
function renderLitEdge(
  edge: PlacedEdge,
  intervals: ReadonlyArray<LitInterval>,
  seconds: number,
): string {
  const { values, keyTimes } = litTiming(intervals);
  return (
    `<path class="edge-lit ${edge.cls}" d="${edge.d}" ` +
    `data-from="${escape(edge.from)}" data-to="${escape(edge.to)}" data-lit>` +
    `<animate attributeName="opacity" calcMode="discrete" values="${values}" ` +
    `keyTimes="${keyTimes}" dur="${seconds}s" repeatCount="indefinite"/>` +
    `</path>`
  );
}

/** The marker-end for a flow edge, or nothing for order guides. */
function edgeMarker(prefix: string, cls: string): string {
  const id = markerId(prefix, cls);
  return id === null ? "" : ` marker-end="url(#${id})"`;
}

function renderEdges(layout: PlateLayout, prefix: string, state: PlateState | undefined): string {
  const edges = [...layout.edges].sort(
    (a, b) =>
      EDGE_ORDER[a.cls] - EDGE_ORDER[b.cls] ||
      (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0),
  );
  return edges
    .map((edge) => {
      // A centre-run edge carries no marker itself: its head stub ends at
      // the target border and carries it, so the arrowhead stays visible
      // above the unit shape. A lane-routed edge keeps its marker on the
      // path, as before.
      const base =
        `<path class="edge ${edge.cls}" d="${edge.d}"` +
        (edge.head === null ? edgeMarker(prefix, edge.cls) : "") +
        ` data-from="${escape(edge.from)}" data-to="${escape(edge.to)}"/>`;
      const head =
        edge.head === null
          ? ""
          : `<path class="edge head ${edge.cls}" d="${edge.head}"${edgeMarker(prefix, edge.cls)} ` +
            `data-from="${escape(edge.from)}" data-to="${escape(edge.to)}"/>`;
      // A stateful plate carries no SMIL at all: the overlay is the animation.
      const intervals =
        state === undefined && layout.walkSeconds > 0
          ? layout.walkTimeline.edges.get(`${edge.cls}:${edge.from}→${edge.to}`)
          : undefined;
      // A route leaving a router carries its name above the line, in the
      // plate's own label type; a route without a name shows none.
      const labelled = edge.label === null
        ? ""
        : `<text class="label edge-label" x="${num2(edge.lx)}" y="${num2(edge.ly)}" text-anchor="middle" ` +
          `data-from="${escape(edge.from)}" data-to="${escape(edge.to)}">${escape(edge.label)}</text>`;
      return intervals === undefined || intervals.length === 0
        ? base + head + labelled
        : base + renderLitEdge(edge, intervals, layout.walkSeconds) + head + labelled;
    })
    .join("");
}

/** The grouped inputs' marks: one amber bolt or one red dash per source. */
function renderMarks(layout: PlateLayout): string {
  return layout.marks
    .map((mark) => {
      const data = `data-mark="${mark.cls}" data-from="${escape(mark.source)}"`;
      return mark.cls === "error"
        ? `<text class="mark mark-error" x="${num2(mark.x)}" y="${num2(mark.y)}" dy="0.9" ${data}>⚡</text>`
        : `<path class="mark mark-fail" d="M${num2(mark.x - 1.2)} ${num2(mark.y)}h2.4" ${data}/>`;
    })
    .join("");
}

/** The grouped inputs' buses: one line per handler and class, arrow included. */
function renderBuses(layout: PlateLayout, prefix: string): string {
  return layout.buses
    .map(
      (bus) =>
        `<path class="edge ${bus.cls} bus" d="${bus.d}"${edgeMarker(prefix, bus.cls)} ` +
        `data-bus="${escape(bus.to)}"/>`,
    )
    .join("");
}

/** The flow's ends: the `✓ done` terminal under each node with no pass exit. */
function renderDones(layout: PlateLayout): string {
  return layout.dones
    .map(
      (done) =>
        `<text class="done" x="${num2(done.x)}" y="${num2(done.y)}" text-anchor="middle" ` +
        `data-done="${escape(done.name)}">✓ done</text>`,
    )
    .join("");
}

/** The `--nc` accent of a harness stem, as a style attribute or nothing. */
function harnessStyle(harness: string | null): string {
  const color = harnessColor(harness);
  return color === null ? "" : ` style="--nc:${color}"`;
}

/** The small corner badge: a dark disc under a check or a cross. */
function renderBadge(mark: Mark, cx: number, cy: number): string {
  const d = mark.status === "pass"
    ? `M${num2(cx - 1.2)} ${num2(cy + 0.1)}l0.8 0.8l1.6 -1.8`
    : `M${num2(cx - 0.9)} ${num2(cy - 0.9)}l1.8 1.8M${num2(cx + 0.9)} ${num2(cy - 0.9)}l-1.8 1.8`;
  return (
    `<g class="state-badge">` +
    `<circle class="state-badge-bg" cx="${num2(cx)}" cy="${num2(cy)}" r="2.2"/>` +
    `<path class="state-badge-mark" d="${d}"/>` +
    `</g>`
  );
}

/** The lit unit's pulsing ring; static when motion is reduced. */
function renderRing(cx: number, cy: number, r: number): string {
  return `<circle class="state-ring" cx="${num2(cx)}" cy="${num2(cy)}" r="${num2(r)}"/>`;
}

/** The rect a unit's glow copies: a node's shape or an ensemble's outline. */
interface UnitTwin {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rx: number;
  rotate: number;
}

function nodeTwin(node: PlacedNode): UnitTwin {
  const geom = GEOM[node.shape];
  return {
    name: node.name,
    x: node.x,
    y: node.y,
    w: geom.w,
    h: geom.h,
    rx: geom.rx,
    rotate: geom.rot,
  };
}

function groupTwin(group: PlacedGroup): UnitTwin {
  return { name: group.name, x: group.x, y: group.y, w: group.w, h: group.h, rx: 2, rotate: 0 };
}

/** A unit twin's opening tag, without the close, so a child may animate it. */
function twinOpen(twin: UnitTwin): string {
  const rotate =
    twin.rotate === 0 ? "" : ` transform="rotate(${twin.rotate} ${twin.x} ${twin.y})"`;
  return (
    `<rect class="unit-lit" x="${num2(twin.x - twin.w / 2)}" y="${num2(twin.y - twin.h / 2)}" ` +
    `width="${twin.w}" height="${twin.h}" rx="${twin.rx}" ` +
    `fill="var(--canopy,#00a9a0)" fill-opacity="0.18" stroke="var(--canopy,#00a9a0)" stroke-width="0.7" ` +
    `data-lit data-name="${escape(twin.name)}"${rotate}`
  );
}

/**
 * The catalogue's lit unit: the unit's own rect behind it, riding a
 * discrete SMIL opacity that turns on only while the dot is inside its
 * extent. `prefers-reduced-motion` hides it whole.
 */
function renderLitUnit(
  twin: UnitTwin,
  intervals: ReadonlyArray<LitInterval>,
  seconds: number,
): string {
  const { values, keyTimes } = litTiming(intervals);
  return (
    `${twinOpen(twin)}>` +
    `<animate attributeName="opacity" calcMode="discrete" values="${values}" ` +
    `keyTimes="${keyTimes}" dur="${seconds}s" repeatCount="indefinite"/>` +
    `</rect>`
  );
}

/** The remote's lit unit: the same glow, static, for a running unit. */
function renderStaticLitUnit(twin: UnitTwin): string {
  return `${twinOpen(twin)}/>`;
}

/** The catalogue's glow: one lit twin per unit the walk visits, behind them. */
function renderLits(layout: PlateLayout): string {
  if (layout.walkSeconds <= 0) {
    return "";
  }
  const units = [
    ...layout.nodes.map((node) => ({
      twin: nodeTwin(node),
      intervals: layout.walkTimeline.units.get(node.name) ?? [],
    })),
    ...layout.groups.map((group) => ({
      twin: groupTwin(group),
      intervals: layout.walkTimeline.units.get(group.name) ?? [],
    })),
  ].filter((unit) => unit.intervals.length > 0);
  if (units.length === 0) {
    return "";
  }
  return `<g class="lits">${units
    .map((unit) => renderLitUnit(unit.twin, unit.intervals, layout.walkSeconds))
    .join("")}</g>`;
}

/** The glow twin of a running ensemble member: its own chip, where the token sits. */
function memberTwin(groupName: string, member: PlacedMember, index: number): UnitTwin {
  return {
    name: member.label === "" ? `${groupName}#${index + 1}` : member.label,
    x: member.x,
    y: member.y,
    w: MEMBER_GEOM.w,
    h: MEMBER_GEOM.h,
    rx: 1,
    rotate: 0,
  };
}

function renderMember(
  groupName: string,
  member: PlacedMember,
  index: number,
  mark: Mark | null,
  current: boolean,
): string {
  const harness = member.harness === null
    ? ""
    : `<text class="harness" x="${member.x}" y="${member.y}" dy="${MEMBER_HARNESS_DY}" text-anchor="middle">${escape(member.harness)}</text>`;
  const stateCls = mark === null ? "" : ` state-${mark.status}`;
  const stateData = mark === null ? "" : ` data-state="${mark.status}"`;
  const currentData = current ? ` data-current="true"` : "";
  const title = mark === null
    ? ""
    : `<title>${escape(member.label)} — ${STATE_WORD[mark.status]}</title>`;
  const twin = mark?.lit === true ? renderStaticLitUnit(memberTwin(groupName, member, index)) : "";
  const ring = mark?.lit === true
    ? renderRing(member.x, member.y, Math.max(MEMBER_GEOM.w, MEMBER_GEOM.h) / 2 + 1.7)
    : "";
  const badge = mark !== null && mark.status !== "running"
    ? renderBadge(mark, member.x + MEMBER_GEOM.w / 2, member.y - MEMBER_GEOM.h / 2)
    : "";
  return (
    `<g class="member${stateCls}" data-name="${escape(groupName)}" data-i="${index + 1}" ` +
    `data-cx="${member.x}" data-cy="${member.y}"${stateData}${currentData}${harnessStyle(member.harness)}>` +
    title +
    `<rect class="member-shape" x="${member.x - MEMBER_GEOM.w / 2}" y="${member.y - MEMBER_GEOM.h / 2}" ` +
    `width="${MEMBER_GEOM.w}" height="${MEMBER_GEOM.h}" rx="1"/>` +
    twin +
    ring +
    `<text class="member-label" x="${member.x}" y="${member.y}" dy="0.7">${escape(member.label)}</text>` +
    harness +
    badge +
    `</g>`
  );
}

/**
 * Whether the ensemble's own key runs: then the whole box glows. A running
 * member lights its own chip instead (renderMember), where the token sits,
 * so the glow never floats apart from the dot.
 */
function groupRunning(state: PlateState | undefined, group: PlacedGroup): boolean {
  if (state === undefined) {
    return false;
  }
  return statusOf(state, group.name) === "running";
}

function renderGroups(layout: PlateLayout, state: PlateState | undefined): string {
  return layout.groups
    .map((group) => {
      const members = group.members
        .map((member, index) => {
          const keys = [member.label, `${group.name}#${index + 1}`];
          const current = state?.current !== undefined && keys.includes(state.current);
          return renderMember(group.name, member, index, markOf(state, keys), current);
        })
        .join("");
      const twin = groupRunning(state, group) ? renderStaticLitUnit(groupTwin(group)) : "";
      const labelX = groupLabelX(group);
      const maxLabelW = group.w - GROUP_LABEL_PAD * 2;
      return (
        `<g class="ensemble" data-name="${escape(group.name)}">` +
        `<rect class="group-box" x="${group.x - group.w / 2}" y="${group.y - group.h / 2}" ` +
        `width="${group.w}" height="${group.h}" rx="2"/>` +
        twin +
        renderGroupLabel(
          "group-title",
          labelX,
          groupTitleY(group),
          group.title,
          maxLabelW,
          group.name.toUpperCase(),
          `${group.name} · ${group.minPass}/${group.members.length} members`,
          true,
        ) +
        renderGroupLabel("group-subtitle", labelX, groupSubtitleY(group), group.subtitle, maxLabelW) +
        members +
        `</g>`
      );
    })
    .join("");
}

/**
 * A router's fan-out mark, or a join's converge mark: three short lines
 * leaving the router's right side, or entering the join's left side. Both
 * ride the plate's pale stroke — no new colour.
 */
function renderShapeMark(node: PlacedNode): string {
  if (node.shape !== "router" && node.shape !== "join") {
    return "";
  }
  const above = num2(node.y - 0.9);
  const middle = num2(node.y);
  const below = num2(node.y + 0.9);
  const start = node.shape === "router"
    ? num2(node.x + (GEOM.router.w * Math.SQRT2) / 2 + 0.4)
    : num2(node.x - GEOM.join.w / 2 - 1.2);
  return `<path class="shape-mark" d="M${start} ${above}h0.8M${start} ${middle}h0.8M${start} ${below}h0.8"/>`;
}

function renderNode(node: PlacedNode, mark: Mark | null, current: boolean): string {
  const geom = GEOM[node.shape];
  const rotate = geom.rot === 0 ? "" : ` transform="rotate(${geom.rot} ${node.x} ${node.y})"`;
  const dataHarness = node.harness === null ? "" : ` data-harness="${escape(node.harness)}"`;
  const label = `<text class="label" x="${node.x}" y="${node.y}" dy="${TYPE.labelDy}" text-anchor="middle">${escape(plateLabel(node.name))}</text>`;
  const harness = node.harness === null
    ? ""
    : `<text class="harness" x="${node.x}" y="${node.y}" dy="${TYPE.harnessDy}" text-anchor="middle">${escape(node.harness)}</text>`;
  // With a state the title names the state — the palette alone cannot tell
  // passed from failed — without one it keeps reading like the catalogue's.
  const title = mark === null
    ? `<title>${escape(node.name)} (${escape(node.docKind)})</title>`
    : `<title>${escape(node.name)} — ${STATE_WORD[mark.status]}</title>`;
  const stateCls = mark === null ? "" : ` state-${mark.status}`;
  const stateData = mark === null ? "" : ` data-state="${mark.status}"`;
  const currentData = current ? ` data-current="true"` : "";
  const twin = mark?.lit === true ? renderStaticLitUnit(nodeTwin(node)) : "";
  const ring = mark?.lit === true
    ? renderRing(node.x, node.y, Math.max(geom.w, geom.h) / 2 + 2.2)
    : "";
  const badge = mark !== null && mark.status !== "running"
    ? renderBadge(mark, node.x + geom.w / 2, node.y - geom.h / 2)
    : "";
  return (
    `<g class="node shape-${node.shape}${stateCls}" data-name="${escape(node.name)}" ` +
    `data-cx="${node.x}" data-cy="${node.y}" data-w="${node.w}" data-h="${node.h}" ` +
    `data-rank="${node.rank}" data-lane="${node.lane}"${stateData}${currentData}${dataHarness}${harnessStyle(node.harness)}>` +
    title +
    `<rect class="shape" x="${node.x - geom.w / 2}" y="${node.y - geom.h / 2}" ` +
    `width="${geom.w}" height="${geom.h}" rx="${geom.rx}"${rotate}/>` +
    renderShapeMark(node) +
    twin +
    ring +
    label +
    harness +
    badge +
    `</g>`
  );
}

/** Round to two decimals so label positions print without float noise. */
function num2(value: number): number {
  return Math.round(value * 100) / 100;
}

function renderNodes(layout: PlateLayout, state: PlateState | undefined): string {
  return layout.nodes
    .map((node) => renderNode(node, markOf(state, [node.name]), state?.current === node.name))
    .join("");
}

/**
 * Where the token stops under a state: `current`, else the first unit the
 * map calls running, resolved against the drawn nodes and then the drawn
 * ensemble members. Null when the name is not on the drawing at all.
 */
function litPoint(layout: PlateLayout, state: PlateState): { x: number; y: number } | null {
  const key = state.current ?? Object.keys(state.nodes).find((name) => state.nodes[name] === "running");
  if (key === undefined) {
    return null;
  }
  const node = layout.nodes.find((placed) => placed.name === key);
  if (node !== undefined) {
    return { x: node.x, y: node.y };
  }
  for (const group of layout.groups) {
    for (const [index, member] of group.members.entries()) {
      if (member.label === key || `${group.name}#${index + 1}` === key) {
        return { x: member.x, y: member.y };
      }
    }
  }
  const group = layout.groups.find((placed) => placed.name === key);
  return group === undefined ? null : { x: group.x, y: group.y };
}

function renderToken(layout: PlateLayout, state: PlateState | undefined): string {
  // With a state the token stops on the running unit; without one it walks
  // the whole chain like the catalogue's plate.
  if (state !== undefined) {
    const at = litPoint(layout, state);
    return at === null
      ? ""
      : `<circle class="token" r="1.1" cx="${num2(at.x)}" cy="${num2(at.y)}"/>`;
  }
  if (layout.walk === null) {
    return "";
  }
  // The circle rides at the animation path's point: its own centre stays at
  // the local origin, because the motion transform adds to cx/cy instead of
  // replacing them — a nonzero centre would offset the token off the path.
  return (
    `<circle class="token" r="1.1" cx="0" cy="0">` +
    `<animateMotion dur="${layout.walkSeconds}s" repeatCount="indefinite" path="${layout.walk}"/>` +
    `</circle>`
  );
}

function renderLayout(layout: PlateLayout, state: PlateState | undefined, prefix: string): string {
  const ensembles = layout.groups.map((group) => group.name);
  const parts = [
    layout.order.length === 0 ? null : `Nodes in order: ${layout.order.join(", ")}.`,
    ensembles.length === 0 ? null : `Ensembles: ${ensembles.join(", ")}.`,
  ].filter((part) => part !== null);
  const desc = parts.join(" ");
  const cls = "plate-svg plate-h";
  // The overlays' CSS rides only on a stateful or a lit render: a plate
  // with no walk stays byte-identical to before.
  const needsLit =
    state === undefined &&
    layout.walkSeconds > 0 &&
    (layout.walkTimeline.units.size > 0 || layout.walkTimeline.edges.size > 0);
  const style =
    plateStyle(prefix) +
    (state === undefined ? "" : stateStyle()) +
    (needsLit ? litStyle() : "");
  return (
    `<svg class="${cls}" viewBox="0 0 ${layout.width} ${layout.height}" ` +
    `width="${Math.round(layout.width * PLATE_SCALE)}" height="${Math.round(layout.height * PLATE_SCALE)}" ` +
    `role="img" xmlns="http://www.w3.org/2000/svg">` +
    `<title>${escape(layout.name)}</title>` +
    `<desc>${escape(desc)}</desc>` +
    `<style>${style}</style>` +
    markerDefs(prefix) +
    `<g class="edges">${renderEdges(layout, prefix, state)}${renderBuses(layout, prefix)}</g>` +
    (state === undefined ? renderLits(layout) : "") +
    `<g class="groups">${renderGroups(layout, state)}</g>` +
    `<g class="nodes">${renderNodes(layout, state)}</g>` +
    `<g class="marks">${renderMarks(layout)}</g>` +
    `<g class="dones">${renderDones(layout)}</g>` +
    renderToken(layout, state) +
    `</svg>`
  );
}

/**
 * Render a graph document as a self-contained Canopy plate: ranks left to
 * right, the horizontal layout. An unreadable document draws nothing: the
 * pages only ever pass validated graphs.
 *
 * The optional state overlays a live run on the same drawing: running and
 * current units get a pulsing teal ring (static under reduced motion) with
 * the token stopped on them, passed units a check badge, failed ones a red
 * cross badge and a red stroke, and every marked unit a `<title>` naming
 * its state. Without the state the output is byte-identical to the plain
 * plate.
 *
 * The optional `random` decides the animated walk's fail edges: at a unit
 * carrying one, a draw below FAIL_CHANCE rides it, at most FAIL_CAP per
 * walk, and the ridden edge lights while the walker is on it. The default
 * draw never fails a unit — the pure happy path — so a caller that passes
 * none keeps the old walk, byte for byte.
 *
 * The optional `markerSeed` scopes the arrowhead marker ids — `{seed}-arrow`
 * — so two plates in one page each resolve their markers inside their own
 * svg. The default keeps single-plate pages working unchanged.
 */
/** Options for `renderPlate` and `renderNodePlate`: `errorEdges` draws them. */
export interface PlateRenderOptions {
  errorEdges?: boolean;
}

export function renderPlate(
  document: GraphDocument,
  state?: PlateState,
  random: () => number = happyRandom,
  markerSeed = "plate",
  options: PlateRenderOptions = {},
): string {
  const layoutOptions: PlateLayoutOptions = { errorEdges: options.errorEdges };
  const layout = layoutPlate(document, random, layoutOptions);
  return layout === null ? "" : renderLayout(layout, state, markerSeed);
}

/**
 * Render one node document as a plate: the single node (or ensemble) drawn
 * with the same vocabulary, by running it through the same layout as a
 * one-unit graph. An unreadable document draws nothing. The optional
 * `markerSeed` scopes the marker ids like `renderPlate`'s.
 */
export function renderNodePlate(
  document: NodeDocument,
  markerSeed = "plate",
  options: PlateRenderOptions = {},
): string {
  if (!isRecord(document) || !isString(document["name"]) || !isString(document["kind"])) {
    return "";
  }
  const config = isRecord(document["config"]) ? document["config"] : {};
  const name = document["name"];
  const kind = document["kind"];
  if (kind === "ensemble") {
    const members = config["members"];
    const graph: GraphDocument = {
      name,
      nodes: [],
      edges: [],
      ensembles: [
        {
          name,
          kind: isString(config["kind"]) ? config["kind"] : "parallel",
          min_pass: isNumber(config["min_pass"])
            ? config["min_pass"]
            : isArray(members)
            ? members.length
            : 0,
          members: isArray(members) ? members.filter((member) => isRecord(member)) : [],
        },
      ],
    };
    return renderPlate(graph, undefined, undefined, markerSeed, options);
  }
  const graph: GraphDocument = {
    name,
    nodes: [{ name, kind, position: 1, config }],
    edges: [],
  };
  return renderPlate(graph, undefined, undefined, markerSeed, options);
}
