// SPDX-License-Identifier: Apache-2.0
// The computer layout's session bar: the session name, its tabs and its
// tools in one thin row above the terminal. Left to right: the name; the
// Session, Files, Graphs and Web tabs (Web only while the tunnel has a
// port or an open page); then at the far right the zoom-out button, the
// current font size, the zoom-in button, the Prompt Builder, quick
// prompts, attach, dictation and fullscreen buttons, and the "…" menu
// with Rename and Close. The tab buttons are text-only and the active one
// wears the accent underline; every tool button keeps its own icon, its
// hover name and its label. The phone chrome is untouched: this bar hides
// below the computer breakpoint, where the session-chrome shows instead.

import { icon } from "./icons-dom.js";
import { desktopFontSize } from "./term-controls.js";

/** The tabs the session bar offers, in bar order. */
export type DesktopBarPane = "session" | "files" | "graphs" | "web";

/** What the bar renders around: the name, the tabs and the font readout. */
export interface DesktopBarState {
  name: string;
  /** The tab wearing the accent underline. */
  active: DesktopBarPane;
  /** False while the host has no shelf: the Files tab stays shut. */
  filesVisible: boolean;
  /** True while the tunnel lists a port or holds an open page. */
  webVisible: boolean;
}

/** Who the bar talks to: the pane switch, the tunnel panel and the menu. */
export interface DesktopBarCallbacks {
  /** A Session, Files or Graphs tab: switch the pane (and its panel). */
  onTab: (pane: "session" | "files" | "graphs") => void;
  /** The Web tab: toggle the tunnel panel. */
  onWebToggle: () => void;
  /** Rename: prompt for the new session name. */
  onRename: () => void;
  /** Close: confirm, then close the session. */
  onClose: () => void;
}

/**
 * The bar's skeleton: the name, the four tabs and the tools row. The
 * terminal tool buttons ride the tools row in bar order (their ids and
 * handlers move with them, so nothing is wired twice); the font readout
 * and the menu are the bar's own. Hidden tabs stay in the DOM so syncing
 * them is one hidden flag, like the phone chrome.
 */
export function renderDesktopSessionBar(state: DesktopBarState): string {
  const tab = (pane: DesktopBarPane, label: string, selected: boolean, hidden: boolean): string =>
    `<button type="button" role="tab" id="bar-tab-${pane}" aria-selected="${selected ? "true" : "false"}" aria-label="${label}" title="${label}"${hidden ? " hidden" : ""}>${label}</button>`;
  return (
    `<span class="session-title bar-session-name" id="bar-session-name"></span>` +
    `<div class="bar-tabs" role="tablist" aria-label="Session, files and graphs">` +
    tab("session", "Session", state.active === "session", false) +
    tab("files", "Files", state.active === "files", !state.filesVisible) +
    tab("graphs", "Graphs", state.active === "graphs", false) +
    tab("web", "Web", state.active === "web", !state.webVisible) +
    `</div>` +
    `<div class="bar-tools" role="toolbar" aria-label="Terminal tools">` +
    `<span class="bar-font-px" id="bar-font-px" role="status"></span>` +
    `<button type="button" id="bar-menu" aria-label="Session menu" title="Session menu" aria-haspopup="menu" aria-expanded="false">${icon("ellipsis")}</button>` +
    `<div class="bar-menu" id="bar-menu-list" role="menu" hidden>` +
    `<button type="button" role="menuitem" id="bar-rename">Rename session</button>` +
    `<button type="button" role="menuitem" id="bar-close">Close session</button>` +
    `</div>` +
    `</div>`
  );
}

/**
 * The terminal tools riding the bar, in bar order: zoom out, the font
 * size, zoom in, Builder, Quick, Attach, dictate and fullscreen. The
 * Keys, Copy and Paste buttons never ride it: they stay in the phone
 * layout. Missing buttons (Quick or dictate the host never offered,
 * fullscreen the browser cannot honour) are skipped, never waited for.
 */
export const BAR_TOOL_IDS = [
  "term-zoom-out",
  "term-zoom-in",
  "term-builder",
  "term-quickinput",
  "term-attach",
  "term-dictate",
  "term-fullscreen",
] as const;

/**
 * Seat the terminal tools in the bar in bar order: the readout sits
 * between the zoom buttons and the menu closes the row. Appending moves
 * each button out of the hidden phone row (its listeners ride along);
 * every later call only repairs the order. Idempotent and safe to run
 * on every repaint.
 */
export function placeBarTools(bar: HTMLElement, root: ParentNode): void {
  const tools = bar.querySelector<HTMLElement>(".bar-tools");
  const readout = bar.querySelector<HTMLElement>("#bar-font-px");
  const menu = bar.querySelector<HTMLElement>("#bar-menu");
  if (!tools || !readout || !menu) {
    return;
  }
  const find = (id: string): HTMLElement | null =>
    bar.querySelector<HTMLElement>(`#${id}`) ??
    root.querySelector<HTMLElement>(`#${id}`) ??
    bar.ownerDocument.querySelector<HTMLElement>(`#${id}`);
  // The zoom buttons flank the readout; the rest follow it in bar order.
  const ordered: HTMLElement[] = [];
  const zoomOut = find("term-zoom-out");
  if (zoomOut) {
    ordered.push(zoomOut);
  }
  ordered.push(readout);
  const zoomIn = find("term-zoom-in");
  if (zoomIn) {
    ordered.push(zoomIn);
  }
  for (const id of ["term-builder", "term-quickinput", "term-attach", "term-dictate", "term-fullscreen"]) {
    const button = find(id);
    if (button) {
      ordered.push(button);
    }
  }
  ordered.push(menu);
  // Only move nodes that are out of place: re-appending an already-ordered
  // child detaches it and drops focus from the active button on repaint.
  ordered.forEach((node, index) => {
    if (tools.children[index] !== node) {
      tools.insertBefore(node, tools.children[index] ?? null);
    }
  });
  paintFontReadout(bar);
}

/**
 * Seat the bar's riders back in the hidden phone row: a narrower or
 * touch window owns the controls again. The row keeps whatever order it
 * had; the phone's own render restores the canonical one on its repaint.
 */
export function restoreBarTools(root: ParentNode): void {
  const scope: ParentNode = root instanceof Element ? (root.ownerDocument ?? root) : root;
  const row = scope.querySelector<HTMLElement>(".term-controls");
  if (!row) {
    return;
  }
  for (const id of BAR_TOOL_IDS) {
    const button = scope.querySelector<HTMLElement>(`#${id}`);
    if (button !== null && button.parentElement !== row) {
      row.append(button);
    }
  }
}

/** The readout between the zoom buttons: the current size in px. */
export function paintFontReadout(bar: HTMLElement): void {
  const readout = bar.querySelector<HTMLElement>("#bar-font-px");
  if (readout) {
    const px = desktopFontSize();
    readout.textContent = `${px} px`;
    readout.setAttribute("aria-label", `Terminal font size ${px} pixels`);
    readout.title = "Terminal font size";
  }
}

/**
 * Wire the bar once: tabs switch the pane, the zoom taps repaint the
 * readout beside them, the menu opens Rename and Close, and a tap
 * anywhere outside shuts the menu. A second call is a no-op.
 */
export function wireDesktopSessionBar(bar: HTMLElement, callbacks: DesktopBarCallbacks): void {
  if (bar.dataset["wired"] === "1") {
    return;
  }
  bar.dataset["wired"] = "1";
  const menu = bar.querySelector<HTMLElement>("#bar-menu-list");
  const menuButton = bar.querySelector<HTMLButtonElement>("#bar-menu");
  const setMenu = (open: boolean): void => {
    menu?.toggleAttribute("hidden", !open);
    menuButton?.setAttribute("aria-expanded", open ? "true" : "false");
  };
  bar.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    if (!(target instanceof HTMLButtonElement)) {
      return;
    }
    if (target.id === "bar-menu") {
      setMenu(menu?.hidden === true);
      return;
    }
    if (target.id === "bar-rename") {
      setMenu(false);
      callbacks.onRename();
      return;
    }
    if (target.id === "bar-close") {
      setMenu(false);
      callbacks.onClose();
      return;
    }
    if (target.id === "term-zoom-out" || target.id === "term-zoom-in") {
      // The button's own handler (wired by the session route) stepped the
      // font first: this listener runs after it and repaints the readout.
      paintFontReadout(bar);
      return;
    }
    const tab = target.id.match(/^bar-tab-(session|files|graphs|web)$/)?.[1];
    if (tab === "web") {
      setMenu(false);
      callbacks.onWebToggle();
    } else if (tab === "session" || tab === "files" || tab === "graphs") {
      setMenu(false);
      callbacks.onTab(tab);
    }
  });
  const onDocumentClick = (event: Event): void => {
    if (!bar.isConnected) {
      bar.ownerDocument.removeEventListener("click", onDocumentClick);
      return;
    }
    const inside = event.target instanceof Node && bar.contains(event.target);
    if (!inside && menu && !menu.hidden) {
      setMenu(false);
    }
  };
  bar.ownerDocument.addEventListener("click", onDocumentClick);
}

/**
 * Bring the bar up to date without rebuilding it (a rebuild would drop
 * the tool buttons riding it): the name, the active underline, the Files
 * and Web tabs' visibility and the font readout.
 */
export function syncDesktopSessionBar(bar: HTMLElement, state: DesktopBarState): void {
  const name = bar.querySelector<HTMLElement>("#bar-session-name");
  if (name && name.textContent !== state.name) {
    name.textContent = state.name;
  }
  for (const pane of ["session", "files", "graphs", "web"] as const) {
    const tab = bar.querySelector<HTMLElement>(`#bar-tab-${pane}`);
    if (tab) {
      tab.setAttribute("aria-selected", state.active === pane ? "true" : "false");
    }
  }
  bar.querySelector<HTMLElement>("#bar-tab-files")?.toggleAttribute("hidden", !state.filesVisible);
  bar.querySelector<HTMLElement>("#bar-tab-web")?.toggleAttribute("hidden", !state.webVisible);
  paintFontReadout(bar);
}
