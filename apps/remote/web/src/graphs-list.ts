// SPDX-License-Identifier: Apache-2.0
// The Graphs tab of the home screen: one row per graph the host reports —
// name, status chip with icon and word, done/total with a thin progress
// bar, the current spec and the workdir — plus the status vocabulary the
// graph view's header reuses. Read-only: a row opens the graph, nothing
// here pauses, continues or resets anything.

import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import { icon } from "./icons-dom.js";
import type { RemoteIconName } from "./icons-dom.js";
import type { GraphSummary, SpecStatus } from "./protocol.js";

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
  onReload: () => void;
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The done/total fraction and the bar behind it, as one fragment. The
 * text always counts specs; the bar fills from the running spec's node
 * progress when the host sends it, falling back to done/total. */
function progress(summary: GraphSummary): string {
  const count = `<span class="graph-count">${summary.done}/${summary.total}</span>`;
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
      return count;
    }
    const clamped = Math.min(nodeDone, nodeTotal);
    const percent = Math.min(100, Math.round((clamped / nodeTotal) * 100));
    return (
      count +
      `<span class="progress" role="presentation">` +
      `<span class="progress-fill" style="width:${percent}%"></span></span>`
    );
  }
  const total = Math.max(summary.total, 0);
  const done = Math.min(Math.max(summary.done, 0), total);
  const percent = total === 0 ? 0 : Math.min(100, Math.round((done / total) * 100));
  return (
    count +
    `<span class="progress" role="presentation">` +
    `<span class="progress-fill" style="width:${percent}%"></span></span>`
  );
}

function row(summary: GraphSummary): string {
  const spec = summary.current_spec === "" ? "" : `<span class="graph-spec">${esc(summary.current_spec)}</span>`;
  const workdir = summary.workdir === "" ? "" : `<span class="graph-workdir">${esc(summary.workdir)}</span>`;
  return (
    `<li><button type="button" class="graph-row" data-graph="${esc(summary.id)}">` +
    `<span class="graph-main">` +
    `<span class="graph-name">${esc(summary.name || summary.id)}</span>` +
    spec +
    workdir +
    `</span>` +
    `<span class="graph-side">` +
    statusChip(summary) +
    `<span class="graph-progress">${progress(summary)}</span>` +
    `</span></button></li>`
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

/** Paint the Graphs tab into `root`; no state, no timers, no network.
 * While `loaded` is false the list is still on its way, so the tactile
 * loading hive holds the stage (its quiet line reads "Loading graphs")
 * instead of the empty state. */
export function renderGraphsList(
  root: HTMLElement,
  items: GraphSummary[],
  callbacks: GraphsListCallbacks,
  loaded: boolean,
): void {
  dropLoadingHive(root);
  root.innerHTML =
    `<div class="sessions-head"><h2>Graphs</h2>` +
    `<button type="button" id="graphs-reload"><span>Reload</span></button></div>` +
    (!loaded
      ? `<div class="graphs-loading"></div>`
      : items.length === 0
        ? `<p class="empty">No graphs running on this machine</p>`
        : `<ul class="graph-list">${items.map(row).join("")}</ul>`);
  if (!loaded) {
    const slot = root.querySelector<HTMLElement>(".graphs-loading");
    if (slot) {
      fitToViewportBottom(slot);
      loadingHives.set(
        root,
        mountHiveLoading(slot, { initialStatus: "Loading graphs", mode: "graphs" }),
      );
    }
  }
  root.querySelector("#graphs-reload")?.addEventListener("click", () => callbacks.onReload());
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-graph]")) {
    button.addEventListener("click", () => {
      const id = button.getAttribute("data-graph");
      if (id) {
        callbacks.onOpen(id, button.querySelector(".graph-name")?.textContent ?? id);
      }
    });
  }
}
