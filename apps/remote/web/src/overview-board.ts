// SPDX-License-Identifier: Apache-2.0
// Computer Overview graphs board: active graphs (running, paused, waiting
// or failed) as cards in two equal columns, and finished graphs as a flat
// list beneath them. Read-only: every card and row opens the graph view;
// nothing here changes a graph's state.

import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import { IDLE_SYNC_VIEW } from "./graphs-sync.js";
import type { SyncView } from "./graphs-sync.js";
import { patchSyncDot, syncDotHtml } from "./graphs-sync-dot.js";
import { graphStatusWord, statusChip } from "./graphs-list.js";
import type { GraphsListCallbacks } from "./graphs-list.js";
import type { GraphSummary } from "./protocol.js";

/** Minimum height kept by the loading hive while the list arrives. */
const MIN_LOADING_HEIGHT_PX = 192;

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The last path segment of a workdir, with trailing slashes stripped. */
export function dirBasename(workdir: string): string {
  const trimmed = workdir.replace(/\/+$/, "");
  if (trimmed === "") {
    return "";
  }
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

/** True when a graph sits in the Finished list rather than the Running board. */
export function isFinishedGraph(summary: Pick<GraphSummary, "status" | "blocked" | "node_states">): boolean {
  if (summary.blocked || summary.node_states?.includes("approval")) {
    return false;
  }
  return summary.status === "completed";
}

/** The word a board card carries for its status: blocked and approval read apart. */
function cardStatusWord(summary: Pick<GraphSummary, "status" | "blocked" | "node_states">): string {
  if (summary.blocked) {
    return "blocked";
  }
  if (summary.status === "running" && summary.node_states?.includes("approval")) {
    return "waiting";
  }
  return graphStatusWord(summary);
}

/** One segment per spec: completed specs filled, the next spec marked current. */
export function specSegments(done: number, total: number, status: string): string {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeDone = Math.min(Math.max(0, Math.floor(done)), safeTotal);
  if (safeTotal === 0) {
    return "";
  }
  const hasCurrent = safeDone < safeTotal && status !== "completed";
  const segments: string[] = [];
  for (let i = 0; i < safeTotal; i++) {
    let state = "pending";
    if (i < safeDone) {
      state = "done";
    } else if (i === safeDone && hasCurrent) {
      state = "current";
    }
    segments.push(`<span class="spec-seg" data-seg="${state}"></span>`);
  }
  const label = hasCurrent
    ? `${safeDone} of ${safeTotal} specs done, spec ${safeDone + 1} current`
    : `${safeDone} of ${safeTotal} specs done`;
  return `<span class="spec-bar" role="img" aria-label="${esc(label)}">${segments.join("")}</span>`;
}

/** One card in the Running grid: name + current node, spec, segmented bar, footer. */
export function graphCard(summary: GraphSummary): string {
  const word = cardStatusWord(summary);
  const safeTotal = Math.max(0, Math.floor(summary.total));
  const safeDone = Math.min(Math.max(0, Math.floor(summary.done)), safeTotal);
  const showState = word !== "running";
  const stateChip = showState ? statusChip({ status: word, blocked: summary.blocked }) : "";
  const node = summary.current_node === "" ? "" : `<span class="graph-card-node">${esc(summary.current_node)}</span>`;
  const spec = summary.current_spec === "" ? "" : `<span class="graph-card-spec">${esc(summary.current_spec)}</span>`;
  const dir = dirBasename(summary.workdir);
  return (
    `<li><button type="button" class="graph-card" data-graph="${esc(summary.id)}" data-status="${esc(word)}" data-listix="graph:${esc(summary.id)}">` +
    `<span class="graph-card-head">` +
    `<span class="graph-card-title">` +
    `<span class="graph-name">${esc(summary.name || summary.id)}</span>` +
    stateChip +
    `</span>` +
    node +
    `</span>` +
    spec +
    specSegments(safeDone, safeTotal, word) +
    `<span class="graph-card-foot">` +
    `<span class="graph-dir">${esc(dir)}</span>` +
    `<span class="graph-specs-count">${safeDone} of ${safeTotal} specs</span>` +
    `</span>` +
    `</button></li>`
  );
}

/** One row in the Finished list: name, monospace directory, and total specs. */
export function finishedRow(summary: GraphSummary): string {
  const count = Math.max(0, Math.floor(summary.total));
  const unit = count === 1 ? "spec" : "specs";
  const dir = dirBasename(summary.workdir);
  return (
    `<li><button type="button" class="graph-finished-row" data-graph="${esc(summary.id)}" data-status="completed" data-listix="graph:${esc(summary.id)}">` +
    `<span class="graph-name">${esc(summary.name || summary.id)}</span>` +
    `<span class="graph-dir">${esc(dir)}</span>` +
    `<span class="graph-specs-total">${count} ${unit}</span>` +
    `</button></li>`
  );
}

const loadingHives = new WeakMap<HTMLElement, HiveLoadingHandle>();
const paintedSignature = new WeakMap<HTMLElement, string>();
const deferredPaint = new WeakMap<HTMLElement, () => void>();
const pressWired = new WeakSet<HTMLElement>();

function dropLoadingHive(root: HTMLElement): void {
  loadingHives.get(root)?.destroy();
  loadingHives.delete(root);
}

function fitToViewportBottom(slot: HTMLElement): void {
  const top = slot.getBoundingClientRect().top;
  const height = Math.max(MIN_LOADING_HEIGHT_PX, Math.floor(window.innerHeight - top));
  slot.style.height = `${height}px`;
}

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
      globalThis.setTimeout(run, 0);
    }
  };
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

function wireOpens(body: HTMLElement, callbacks: GraphsListCallbacks): void {
  for (const button of body.querySelectorAll<HTMLButtonElement>("[data-graph]")) {
    button.addEventListener("click", () => {
      const id = button.getAttribute("data-graph");
      if (id) {
        callbacks.onOpen(id, button.querySelector(".graph-name")?.textContent ?? id);
      }
    });
  }
}

function splitGraphs(items: GraphSummary[]): {
  attention: GraphSummary[];
  running: GraphSummary[];
  finished: GraphSummary[];
} {
  const attention: GraphSummary[] = [];
  const running: GraphSummary[] = [];
  const finished: GraphSummary[] = [];
  for (const item of items) {
    if (isFinishedGraph(item)) {
      finished.push(item);
      continue;
    }
    const word = cardStatusWord(item);
    if (word === "blocked" || word === "waiting" || word === "failed" || word === "paused") {
      attention.push(item);
    } else {
      running.push(item);
    }
  }
  return { attention, running, finished };
}

function sectionTitleHtml(label: string, count: number): string {
  return `${label} <span class="graph-board-count">${count}</span>`;
}

function boardMarkup(
  attention: GraphSummary[],
  running: GraphSummary[],
  finished: GraphSummary[],
): string {
  const parts: string[] = [];
  let hasTitle = false;
  if (attention.length > 0) {
    parts.push(
      `<section class="graph-board-section" data-board-section="attention" aria-label="Needs attention">` +
        `<ul class="graph-board-grid" data-listix-root="graphs-attention">${attention.map(graphCard).join("")}</ul>` +
        `</section>`,
    );
    hasTitle = true;
  }
  if (running.length > 0) {
    const heading = hasTitle
      ? `<div class="sessions-head graph-board-head"><h2>${sectionTitleHtml("Running", running.length)}</h2></div>`
      : "";
    parts.push(
      `<section class="graph-board-section" data-board-section="running" aria-label="Running">` +
        heading +
        `<ul class="graph-board-grid" data-listix-root="graphs-running">${running.map(graphCard).join("")}</ul>` +
        `</section>`,
    );
    hasTitle = true;
  }
  if (finished.length > 0) {
    const heading = hasTitle
      ? `<div class="sessions-head graph-board-head"><h2>${sectionTitleHtml("Finished", finished.length)}</h2></div>`
      : "";
    parts.push(
      `<section class="graph-board-section" data-board-section="finished" aria-label="Finished">` +
        heading +
        `<ul class="graph-finished-list" data-listix-root="graphs-finished">${finished.map(finishedRow).join("")}</ul>` +
        `</section>`,
    );
  }
  return parts.join("");
}

function paintBody(root: HTMLElement, items: GraphSummary[], callbacks: GraphsListCallbacks, loaded: boolean): void {
  const body = root.querySelector<HTMLElement>(".graphs-body");
  const title = root.querySelector<HTMLElement>(".graph-board-title");
  if (!body || !title) {
    return;
  }
  dropLoadingHive(root);
  const active = document.activeElement;
  const focusedId = active instanceof HTMLElement && body.contains(active) ? active.getAttribute("data-graph") : null;
  const scrollTop = window.scrollY;
  if (!loaded) {
    title.textContent = "Graphs";
    body.innerHTML = `<div class="graphs-loading"></div>`;
    const slot = body.querySelector<HTMLElement>(".graphs-loading");
    if (slot) {
      fitToViewportBottom(slot);
      loadingHives.set(root, mountHiveLoading(slot, { initialStatus: "Loading graphs", mode: "graphs" }));
    }
  } else if (items.length === 0) {
    title.textContent = "Graphs";
    body.innerHTML = `<p class="empty graph-board-empty">No graphs on this machine</p>`;
  } else {
    const { attention, running, finished } = splitGraphs(items);
    if (attention.length > 0) {
      title.innerHTML = sectionTitleHtml("Needs attention", attention.length);
    } else if (running.length > 0) {
      title.innerHTML = sectionTitleHtml("Running", running.length);
    } else {
      title.innerHTML = sectionTitleHtml("Finished", finished.length);
    }
    body.innerHTML = boardMarkup(attention, running, finished);
  }
  wireOpens(body, callbacks);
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

function applyBoard(root: HTMLElement, items: GraphSummary[], callbacks: GraphsListCallbacks, loaded: boolean): void {
  const signature = JSON.stringify([items, loaded]);
  if (paintedSignature.get(root) === signature) {
    return;
  }
  paintedSignature.set(root, signature);
  paintBody(root, items, callbacks, loaded);
}

/** Paint the computer Overview's graph board into `root`. */
export function renderGraphsBoard(
  root: HTMLElement,
  items: GraphSummary[],
  callbacks: GraphsListCallbacks,
  loaded: boolean,
  view: SyncView = IDLE_SYNC_VIEW,
): void {
  wirePress(root);
  if (root.dataset.pressing === "1" && root.querySelector(".graphs-body")) {
    patchSyncDot(root, view);
    deferredPaint.set(root, () => applyBoard(root, items, callbacks, loaded));
    return;
  }
  if (root.querySelector(".graphs-body") && root.querySelector(".graph-board-title")) {
    patchSyncDot(root, view);
  } else {
    root.innerHTML =
      `<div class="sessions-head graph-board-head">` +
      `<h2 class="graph-board-title">Graphs</h2>${syncDotHtml(view)}` +
      `</div>` +
      `<div class="graphs-body"></div>`;
    paintedSignature.delete(root);
  }
  applyBoard(root, items, callbacks, loaded);
}
