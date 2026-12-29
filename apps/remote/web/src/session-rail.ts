// SPDX-License-Identifier: Apache-2.0
// The computer layout's session rail: the sessions list beside the open
// session, grouped as Agents and Terminals like the sessions home. A row
// opens its session in place; the open one is marked. The owner also gets
// New session and Home; a guest gets Back and Home and only the sessions
// shared with them. Keyboard-native: every row and button is a button.

import { statusDot, formatLastOutput, workdirBasename } from "./protocol.js";
import type { SessionItem } from "./protocol.js";
import { icon } from "./icons-dom.js";

export interface SessionRailCallbacks {
  onOpen: (id: string) => void;
  onNew?: () => void;
  onHome: () => void;
  onToggle: (collapsed: boolean) => void;
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function rowHtml(item: SessionItem, openId: string | null, nowMs: number): string {
  const cliModel = [item.cli, item.model].filter((part) => part !== "").join(" · ");
  const base = workdirBasename(item.workdir);
  const sub = [cliModel, base].filter((part) => part !== "").join(" · ");
  const mark =
    statusDot(item.status) === "dead" ? "square" : item.kind === "terminal" ? "squareTerminal" : "bot";
  const current = openId === item.id ? ` aria-current="true"` : "";
  return (
    `<li><button type="button" class="session-row rail-row" data-session="${esc(item.id)}"${current}>` +
    `<span class="session-kind" data-kind="${mark}" aria-hidden="true">${icon(mark)}</span>` +
    `<span class="dot dot-${esc(statusDot(item.status))}" title="${esc(item.status)}" aria-hidden="true"></span>` +
    `<span class="session-main"><span class="session-name">${esc(item.name || item.id)}</span>` +
    (sub === "" ? "" : `<span class="session-sub">${esc(sub)}</span>`) +
    `</span>` +
    `<span class="session-age">${esc(formatLastOutput(nowMs, item.lastOutputAt))}</span>` +
    `</button></li>`
  );
}

/**
 * Paint the rail into root. Owner rows carry New session and Home; guest
 * rows carry Back and Home. Collapsed renders the toggle only, so the
 * terminal takes the column's width.
 */
export function renderRail(
  root: HTMLElement,
  items: SessionItem[],
  openId: string | null,
  options: {
    collapsed: boolean;
    guest: boolean;
    onOpen: (id: string) => void;
    onNew?: () => void;
    onHome: () => void;
    onToggle: (collapsed: boolean) => void;
  },
): void {
  const nowMs = Date.now();
  const byName = (a: SessionItem, b: SessionItem): number => a.name.localeCompare(b.name);
  const agents = items.filter((item) => item.kind !== "terminal").sort(byName);
  const terminals = items.filter((item) => item.kind === "terminal").sort(byName);
  const group = (title: string, rows: SessionItem[]): string =>
    rows.length === 0
      ? ""
      : `<h3 class="session-group">${esc(title)}</h3>` +
        `<ul class="rail-list">${rows.map((item) => rowHtml(item, openId, nowMs)).join("")}</ul>`;
  const empty =
    items.length === 0
      ? options.guest
        ? `<p class="empty">No sessions shared with you.</p>`
        : `<p class="empty">No sessions on this host.</p>`
      : `${group("Agents", agents)}${group("Terminals", terminals)}`;
  const actions = options.guest
    ? `<button type="button" class="rail-home" data-rail-home><span aria-hidden="true">←</span><span>Back</span></button>` +
      `<button type="button" class="rail-home" data-rail-sessions><span aria-hidden="true">⌂</span><span>Home</span></button>`
    : `<button type="button" class="rail-new" id="rail-new">${icon("plus")}<span>New session</span></button>` +
      `<button type="button" class="rail-home" data-rail-home><span aria-hidden="true">⌂</span><span>Home</span></button>`;
  root.innerHTML =
    `<nav class="rail-nav${options.collapsed ? " rail-collapsed-nav" : ""}" aria-label="Sessions">` +
    `<button type="button" class="rail-toggle" aria-expanded="${options.collapsed ? "false" : "true"}" aria-label="${options.collapsed ? "Expand sessions" : "Collapse sessions"}">` +
    `<span aria-hidden="true">${options.collapsed ? "»" : "«"}</span></button>` +
    (options.collapsed ? "" : `<div class="rail-actions">${actions}</div>${empty}`) +
    `</nav>`;
  root.querySelector(".rail-toggle")?.addEventListener("click", () => {
    options.onToggle(!options.collapsed);
  });
  if (!options.collapsed) {
    root.querySelector("#rail-new")?.addEventListener("click", () => options.onNew?.());
    for (const home of root.querySelectorAll<HTMLButtonElement>("[data-rail-home], [data-rail-sessions]")) {
      home.addEventListener("click", () => options.onHome());
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-session]")) {
      button.addEventListener("click", () => {
        const id = button.getAttribute("data-session");
        if (id) {
          options.onOpen(id);
        }
      });
    }
  }
}
