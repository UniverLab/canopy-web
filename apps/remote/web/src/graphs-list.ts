// SPDX-License-Identifier: Apache-2.0
// The Graphs tab of the home screen: one row per graph the host reports —
// name, status chip with icon and word, done/total with a thin progress
// bar, the current spec and the workdir — plus the status vocabulary the
// graph view's header reuses. Read-only: a row opens the graph, nothing
// here pauses, continues or resets anything. The heading carries the sync
// dot; the list refreshes itself (see graphs-sync.ts).

import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import { icon } from "./icons-dom.js";
import type { RemoteIconName } from "./icons-dom.js";
import { IDLE_SYNC_VIEW } from "./graphs-sync.js";
import type { SyncView } from "./graphs-sync.js";
import { patchSyncDot, syncDotHtml } from "./graphs-sync-dot.js";
import type { GraphSummary, NodeStateWord, SpecStatus } from "./protocol.js";
import { layoutSteps, stepBarLabel } from "./graph-steps.js";

/** The word the chip shows: a blocked graph reads blocked, not paused. */
export function graphStatusWord(summary: Pick<GraphSummary, "status" | "blocked">): string {
  if (summary.blocked) {
    return "blocked";
  }
  return summary.status === "pausing" ? "paused" : summary.status;
}

const STATUS_ICON: Record<string, RemoteIconName> = {
  running: "loader",
  paused: "pause",
  failed: "x",
  completed: "check",
  blocked: "triangleAlert",
};

/** The chip's icon: a spinner while it runs, an alert while it is blocked.
 * Own keys only — a host status like "constructor" must circle, never fall
 * through to a prototype member and break the whole list. */
export function graphStatusIcon(word: string): RemoteIconName {
  return Object.hasOwn(STATUS_ICON, word) ? STATUS_ICON[word] : "circle";
}

/** The status chip: icon plus word, never colour alone. The word is host
 * text, so it rides through esc() into the attributes and the label alike. */
export function statusChip(summary: Pick<GraphSummary, "status" | "blocked">): string {
  const word = graphStatusWord(summary);
  const shown = esc(word);
  const spin = word === "running" ? " chip-spin" : "";
  return (
    `<span class="status-chip${spin}" data-status="${shown}" title="${shown}">` +
    `${icon(graphStatusIcon(word))}<span class="status-word">${shown}</span></span>`
  );
}

/** One checklist mark: its icon and the word behind the icon. */
export interface SpecMark {
  icon: RemoteIconName;
  label: string;
}

const SPEC_MARKS: Record<SpecStatus, SpecMark> = {
  completed: { icon: "check", label: "completed" },
  running: { icon: "circleDot", label: "running" },
  failed: { icon: "x", label: "failed" },
  pending: { icon: "circle", label: "pending" },
};

/** The icon and label the checklist draws for a spec status. */
export function specMark(status: SpecStatus): SpecMark {
  return SPEC_MARKS[status];
}

export interface GraphsListCallbacks {
  onOpen: (id: string, name: string) => void;
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The step bar: one segment per step (merged when the path is long), named
 * from the full list of states, drawn in place of the percent fill. */
function stepBar(states: NodeStateWord[]): string {
  const segments = layoutSteps(states)
    .map((segment) => `<span class="step-seg" data-state="${segment.state}"></span>`)
    .join("");
  return `<span class="progress step-bar" role="img" aria-label="${esc(stepBarLabel(states))}">${segments}</span>`;
}

/** The done/total fraction: it rides the row's top line beside the name,
 * the way the session rows carry their state and age beside theirs. */
function count(summary: GraphSummary): string {
  return `<span class="graph-count">${summary.done}/${summary.total}</span>`;
}

/** The bar behind the fraction, as one fragment. It fills from the running
 * spec's node progress when the host sends it, falling back to done/total. */
function bar(summary: GraphSummary): string {
  const steps = summary.node_states;
  if (steps !== undefined && summary.node_total !== undefined && summary.node_total > 0 && steps.length === summary.node_total) {
    return stepBar(steps);
  }
  // Invalid counters read as absent, exactly like the parser treats them:
  // only non-negative integers steer the bar.
  const nodeDone = summary.node_done;
  const nodeTotal = summary.node_total;
  const nodesValid =
    nodeDone !== undefined &&
    nodeTotal !== undefined &&
    Number.isInteger(nodeDone) &&
    Number.isInteger(nodeTotal) &&
    nodeDone >= 0 &&
    nodeTotal >= 0;
  if (nodesValid) {
    if (nodeTotal === 0) {
      return "";
    }
    const clamped = Math.min(nodeDone, nodeTotal);
    const percent = Math.min(100, Math.round((clamped / nodeTotal) * 100));
    return (
      `<span class="progress" role="presentation">` +
      `<span class="progress-fill" style="width:${percent}%"></span></span>`
    );
  }
  const total = Math.max(summary.total, 0);
  const done = Math.min(Math.max(summary.done, 0), total);
  const percent = total === 0 ? 0 : Math.min(100, Math.round((done / total) * 100));
  return (
    `<span class="progress" role="presentation">` +
    `<span class="progress-fill" style="width:${percent}%"></span></span>`
  );
}

/** One row: the name, the status chip and the fraction share the top line,
 * like the session rows; the spec line below is always present (empty when
 * the graph shows none) so every row keeps the same height. */
function row(summary: GraphSummary): string {
  const spec = `<span class="graph-spec">${esc(summary.current_spec)}</span>`;
  const workdir = summary.workdir === "" ? "" : `<span class="graph-workdir">${esc(summary.workdir)}</span>`;
  const side = bar(summary);
  const progress = side === "" ? "" : `<span class="graph-side">${side}</span>`;
  return (
    `<li><button type="button" class="graph-row rail-row" data-graph="${esc(summary.id)}" data-listix="graph:${esc(summary.id)}">` +
    `<span class="graph-main">` +
    `<span class="graph-top">` +
    `<span class="graph-name">${esc(summary.name || summary.id)}</span>` +
    statusChip(summary) +
    count(summary) +
    `</span>` +
    spec +
    workdir +
    `</span>` +
    progress +
    `</button></li>`
  );
}

/** The loading hive per painted root: repainting replaces the DOM, so the
 * previous mount's timers and frames go with it. */
const loadingHives = new WeakMap<HTMLElement, HiveLoadingHandle>();

function dropLoadingHive(root: HTMLElement): void {
  loadingHives.get(root)?.destroy();
  loadingHives.delete(root);
}

/** The smallest height the loading slot keeps, however low it starts. */
const MIN_LOADING_HEIGHT_PX = 192;

/**
 * Sizes the loading slot from its measured top down to the bottom of the
 * visible screen, so the hive fills the height left under the heading.
 */
function fitToViewportBottom(slot: HTMLElement): void {
  const top = slot.getBoundingClientRect().top;
  const height = Math.max(MIN_LOADING_HEIGHT_PX, Math.floor(window.innerHeight - top));
  slot.style.height = `${height}px`;
}

/** The last list each root painted: an unchanged reply is not painted again. */
const paintedSignature = new WeakMap<HTMLElement, string>();
/** A repaint that arrived while a row was pressed, applied once it ends. */
const deferredPaint = new WeakMap<HTMLElement, () => void>();
const pressWired = new WeakSet<HTMLElement>();

/** Tracks a press on the root: a repaint would swallow the click, so it waits. */
function wirePress(root: HTMLElement): void {
  if (pressWired.has(root)) {
    return;
  }
  pressWired.add(root);
  const endPress = (): void => {
    delete root.dataset.pressing;
    const run = deferredPaint.get(root);
    if (run) {
      deferredPaint.delete(root);
      // The click follows the release: a tick lets it land on the old row.
      globalThis.setTimeout(run, 0);
    }
  };
  // The release is listened for on the window: a mouse dragged off the
  // list and let go outside it must still end the press.
  root.addEventListener("pointerdown", () => {
    root.dataset.pressing = "1";
    const release = (): void => {
      globalThis.removeEventListener("pointerup", release);
      globalThis.removeEventListener("pointercancel", release);
      endPress();
    };
    globalThis.addEventListener("pointerup", release);
    globalThis.addEventListener("pointercancel", release);
  });
}

function mountLoading(root: HTMLElement, body: HTMLElement, loaded: boolean): void {
  if (loaded) {
    return;
  }
  const slot = body.querySelector<HTMLElement>(".graphs-loading");
  if (slot) {
    fitToViewportBottom(slot);
    loadingHives.set(root, mountHiveLoading(slot, { initialStatus: "Loading graphs", mode: "graphs" }));
  }
}

function wireRows(body: HTMLElement, callbacks: GraphsListCallbacks): void {
  for (const button of body.querySelectorAll<HTMLButtonElement>("[data-graph]")) {
    button.addEventListener("click", () => {
      const id = button.getAttribute("data-graph");
      if (id) {
        callbacks.onOpen(id, button.querySelector(".graph-name")?.textContent ?? id);
      }
    });
  }
}

/** Repaints the list body; the heading and its live region stay put. The
 * scroll position and the focused row survive the swap. */
function paintBody(root: HTMLElement, items: GraphSummary[], callbacks: GraphsListCallbacks, loaded: boolean): void {
  const body = root.querySelector<HTMLElement>(".graphs-body");
  if (!body) {
    return;
  }
  dropLoadingHive(root);
  const active = document.activeElement;
  const focusedId = active instanceof HTMLElement && body.contains(active) ? active.getAttribute("data-graph") : null;
  const scrollTop = window.scrollY;
  body.innerHTML =
    !loaded
      ? `<div class="graphs-loading"></div>`
      : items.length === 0
        ? `<p class="empty">No graphs running on this machine</p>`
        : `<ul class="graph-list" data-listix-root="graphs">${items.map(row).join("")}</ul>`;
  mountLoading(root, body, loaded);
  wireRows(body, callbacks);
  if (focusedId !== null) {
    for (const button of body.querySelectorAll<HTMLElement>("[data-graph]")) {
      if (button.getAttribute("data-graph") === focusedId) {
        button.focus({ preventScroll: true });
      }
    }
  }
  if (window.scrollY !== scrollTop) {
    window.scrollTo(0, scrollTop);
  }
}

/** Paint the Graphs tab into `root`; no network, no timers of its own.
 * While `loaded` is false the list is still on its way, so the tactile
 * loading hive holds the stage (its quiet line reads "Loading graphs")
 * instead of the empty state. `view` is the sync dot's state. */
export function renderGraphsList(
  root: HTMLElement,
  items: GraphSummary[],
  callbacks: GraphsListCallbacks,
  loaded: boolean,
  view: SyncView = IDLE_SYNC_VIEW,
): void {
  wirePress(root);
  if (root.dataset.pressing === "1" && root.querySelector(".graphs-body")) {
    patchSyncDot(root, view);
    // The dot is the sync's own: the deferred run repaints the list only.
    deferredPaint.set(root, () => applyList(root, items, callbacks, loaded));
    return;
  }
  if (root.querySelector(".graphs-body")) {
    patchSyncDot(root, view);
  } else {
    root.innerHTML =
      `<div class="sessions-head"><h2>Graphs</h2>${syncDotHtml(view)}</div>` +
      `<div class="graphs-body"></div>`;
    paintedSignature.delete(root);
  }
  applyList(root, items, callbacks, loaded);
}

/** Repaints the body only when the list changed since the last paint. */
function applyList(root: HTMLElement, items: GraphSummary[], callbacks: GraphsListCallbacks, loaded: boolean): void {
  const signature = JSON.stringify([items, loaded]);
  if (paintedSignature.get(root) === signature) {
    return;
  }
  paintedSignature.set(root, signature);
  paintBody(root, items, callbacks, loaded);
}
