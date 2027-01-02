// SPDX-License-Identifier: Apache-2.0
// Shared computer frame: side column beside every screen's content.

import "./desktop-frame.css";
import "./sr-only.css";
import { selectedListix } from "./desktop-keys.js";
import { icon } from "./icons-dom.js";
import { shortAge } from "./protocol.js";
import {
  cardHarness,
  cardKindIcon,
  cardStatus,
  cardStripeClass,
  workdirTwoSegments,
} from "./session-status.js";
import type { CardStatus } from "./session-status.js";
import type { SessionItem } from "./protocol.js";

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Column entry marked current, if any. */
export type DesktopColumnActive = "overview" | "files" | null;

/** Column paint state. */
export interface DesktopColumnState {
  items: SessionItem[];
  /** Host exit code per session, or null. */
  exitCodeOf: (id: string) => number | null;
  /** Open session, highlighted; null on home. */
  openId: string | null;
  /** Entry showing now. */
  active: DesktopColumnActive;
  /** Collapsed: icons only. */
  collapsed: boolean;
  /** False while host link is down. */
  connected: boolean;
  /** Browser now, so tests pin ages. */
  nowMs: number;
}

export interface DesktopColumnCallbacks {
  onOverview: () => void;
  onFiles: () => void;
  onOpenSession: (id: string) => void;
  /** Start a new agent session. */
  onNewAgent: () => void;
  /** Start a new terminal session. */
  onNewTerminal: () => void;
  onToggle: (collapsed: boolean) => void;
}

function cardSecondLine(
  status: CardStatus,
  label: string,
  harness: string,
  age: string,
): string {
  if (status === "working") {
    return `${harness}, working`;
  }
  if (status === "error") {
    return `${harness}, ${label.toLowerCase()}`;
  }
  if (status === "disconnected") {
    return `${harness}, disconnected`;
  }
  return age === "no output yet" ? `${harness}, quiet` : `${harness}, ${age} ago`;
}

function cardHtml(
  item: SessionItem,
  exitCode: number | null,
  connected: boolean,
  nowMs: number,
  openId: string | null,
): string {
  const info = cardStatus(item, { exitCode, connected, nowMs });
  const stripe: CardStatus = info.status;
  const current = openId === item.id ? ` aria-current="true"` : "";
  // The keyboard selection lives on the DOM node, so a repaint would drop
  // it; re-mark the selected card from the module state instead.
  const picked = selectedListix() === `session:${item.id}` ? ` data-selected="true"` : "";
  const age = shortAge(nowMs, item.lastOutputAt);
  const harness = cardHarness(item);
  const kind = cardKindIcon(item);
  const name = item.name || item.id;
  const meta = cardSecondLine(info.status, info.label, harness, age);
  return (
    `<li><button type="button" class="session-card" data-rail-session="${esc(item.id)}" data-session="${esc(item.id)}" data-listix="session:${esc(item.id)}"${current}${picked} title="${esc(name)}">` +
    `<span class="card-stripe ${cardStripeClass(stripe)}" aria-hidden="true"></span>` +
    `<span class="card-kind session-kind" data-kind="${kind}" aria-hidden="true">${icon(kind)}</span>` +
    `<span class="card-text">` +
    `<span class="card-name" title="${esc(name)}">${esc(name)}</span>` +
    `<span class="card-meta">${esc(meta)}</span>` +
    `<span class="card-workdir">${esc(workdirTwoSegments(item.workdir))}</span>` +
    `<span class="card-label sr-only">${esc(info.label)}</span>` +
    `</span></button></li>`
  );
}

function groupHtml(
  kind: "agent" | "terminal",
  title: string,
  items: SessionItem[],
  state: DesktopColumnState,
): string {
  const cards = items
    .map((item) => cardHtml(item, state.exitCodeOf(item.id), state.connected, state.nowMs, state.openId))
    .join("");
  const rows = cards === "" ? `<li><p class="column-empty">None yet.</p></li>` : cards;
  return (
    `<section class="column-group" aria-label="${title}">` +
    `<div class="column-group-head"><h2>${title}</h2>` +
    `<button type="button" class="column-new" data-new="${kind}" aria-label="Start a new ${kind} session" title="Start a new ${kind} session">${icon("plus")}</button></div>` +
    `<ul class="column-cards">${rows}</ul></section>`
  );
}

/** Side column markup. */
export function renderDesktopColumn(state: DesktopColumnState): string {
  const byName = (a: SessionItem, b: SessionItem): number => a.name.localeCompare(b.name);
  const agents = state.items.filter((item) => item.kind !== "terminal").sort(byName);
  const terminals = state.items.filter((item) => item.kind === "terminal").sort(byName);
  const overviewCurrent = state.active === "overview" ? ` aria-current="page"` : "";
  const filesCurrent = state.active === "files" ? ` aria-current="page"` : "";
  // Like the cards below, the entries re-mark the keyboard selection so a
  // repaint keeps the visible focus ring on the selected item.
  const picked = selectedListix();
  const overviewPicked = picked === "overview" ? ` data-selected="true"` : "";
  const filesPicked = picked === "files" ? ` data-selected="true"` : "";
  return (
    `<nav class="desktop-column${state.collapsed ? " column-collapsed" : ""}" aria-label="Sections and sessions" data-listix-root="column">` +
    `<div class="column-entries">` +
    `<div class="column-top-row">` +
    `<button type="button" class="column-entry" data-column="overview" data-listix="overview"${overviewCurrent}${overviewPicked} title="Overview">` +
    `<span class="column-icon" aria-hidden="true">${icon("house")}</span><span class="column-label">Overview</span></button>` +
    `<button type="button" id="column-toggle" aria-expanded="${state.collapsed ? "false" : "true"}" ` +
    `aria-label="${state.collapsed ? "Expand the side column" : "Collapse the side column"}" ` +
    `title="${state.collapsed ? "Expand" : "Collapse"}">${icon(state.collapsed ? "panelLeftOpen" : "panelLeftClose")}</button>` +
    `</div>` +
    `<button type="button" class="column-entry" data-column="files" data-listix="files"${filesCurrent}${filesPicked} title="Files">` +
    `<span class="column-icon" aria-hidden="true">${icon("folder")}</span><span class="column-label">Files</span></button>` +
    `</div>` +
    groupHtml("agent", "Agents", agents, state) +
    groupHtml("terminal", "Terminals", terminals, state) +
    `</nav>`
  );
}

/** Wire column entries, cards, + buttons and toggle. */
export function wireDesktopColumn(root: ParentNode, callbacks: DesktopColumnCallbacks): void {
  root.querySelector('[data-column="overview"]')?.addEventListener("click", () => callbacks.onOverview());
  root.querySelector('[data-column="files"]')?.addEventListener("click", () => callbacks.onFiles());
  for (const card of root.querySelectorAll<HTMLButtonElement>("[data-rail-session]")) {
    card.addEventListener("click", () => {
      const id = card.getAttribute("data-rail-session");
      if (id) {
        callbacks.onOpenSession(id);
      }
    });
  }
  root.querySelector('[data-new="agent"]')?.addEventListener("click", () => callbacks.onNewAgent());
  root.querySelector('[data-new="terminal"]')?.addEventListener("click", () => callbacks.onNewTerminal());
  root.querySelector("#column-toggle")?.addEventListener("click", () => {
    const nav = root.querySelector(".desktop-column");
    callbacks.onToggle(!(nav?.classList.contains("column-collapsed") ?? false));
  });
}
