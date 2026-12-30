// SPDX-License-Identifier: Apache-2.0
// The computer layout's session rail: a flat list of one-line rows beside
// the open session. A row opens its session in place; the open one is
// marked. The owner also gets New session and Home; a guest gets Back and
// Home and only the sessions shared with them. Keyboard-native: every row
// is a button.

import { statusDot, shortAge, workdirBasename } from "./protocol.js";
import type { SessionItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import type { RemoteIconName } from "./icons-dom.js";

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

/** The row's kind mark, the same mark the session menu paints: a dead
 * session is the square the kill left behind, a shell its own terminal,
 * an agent the bot. */
function kindMark(item: SessionItem): RemoteIconName {
  if (statusDot(item.status) === "dead") {
    return "square";
  }
  return item.kind === "terminal" ? "squareTerminal" : "bot";
}

function rowHtml(item: SessionItem, openId: string | null, nowMs: number): string {
  const folder = workdirBasename(item.workdir);
  const current = openId === item.id ? ` aria-current="true"` : "";
  return (
    `<li><button type="button" class="session-row rail-row" data-session="${esc(item.id)}"${current} title="${esc(item.name || item.id)}">` +
    `<span class="dot dot-${esc(statusDot(item.status))}" title="${esc(item.status)}" aria-hidden="true"></span>` +
    `<span class="rail-kind" data-kind="${kindMark(item)}" aria-hidden="true">${icon(kindMark(item))}</span>` +
    `<span class="session-name">${esc(item.name || item.id)}` +
    (folder === "" ? "" : ` <span class="session-sub">${esc(folder)}</span>`) +
    `</span>` +
    `<span class="session-age">${esc(shortAge(nowMs, item.lastOutputAt))}</span>` +
    `</button></li>`
  );
}

/**
 * Paint the rail into root: one flat list where New session and Home
 * (owner) or Back and Home (guest) are rows like the sessions. Collapsed
 * renders the toggle only, so the terminal takes the column's width.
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
  const rows = [...items].sort(byName).map((item) => rowHtml(item, openId, nowMs)).join("");
  const empty =
    items.length === 0
      ? options.guest
        ? `<li><p class="empty">No sessions shared with you.</p></li>`
        : `<li><p class="empty">No sessions on this host.</p></li>`
      : rows;
  // New session, Back and Home ride the same flat list as icon rows, not
  // buttons above it. Every action wears the kit's icon at the same size
  // as the New session's plus, never a text glyph.
  const actions = options.guest
    ? `<li><button type="button" class="session-row rail-row" data-rail-home><span class="rail-icon" aria-hidden="true">${icon("chevronLeft")}</span><span class="session-name">Back</span></button></li>` +
      `<li><button type="button" class="session-row rail-row" data-rail-sessions><span class="rail-icon" aria-hidden="true">${icon("arrowRightToLine")}</span><span class="session-name">Home</span></button></li>`
    : `<li><button type="button" id="rail-new" class="session-row rail-row" data-rail-new><span class="rail-icon" aria-hidden="true">${icon("plus")}</span><span class="session-name">New session</span></button></li>` +
      `<li><button type="button" class="session-row rail-row" data-rail-home><span class="rail-icon" aria-hidden="true">${icon("arrowRightToLine")}</span><span class="session-name">Home</span></button></li>`;
  root.innerHTML =
    `<nav class="rail-nav${options.collapsed ? " rail-collapsed-nav" : ""}" aria-label="Sessions">` +
    `<button type="button" class="rail-toggle" aria-expanded="${options.collapsed ? "false" : "true"}" aria-label="${options.collapsed ? "Expand sessions" : "Collapse sessions"}">` +
    `<span class="rail-icon" aria-hidden="true">${icon(options.collapsed ? "chevronRight" : "chevronLeft")}</span></button>` +
    (options.collapsed ? "" : `<ul class="rail-list">${actions}${empty}</ul>`) +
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
