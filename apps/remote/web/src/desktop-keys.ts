// SPDX-License-Identifier: Apache-2.0
// The computer layout's keyboard: the TUI's shortcuts and list navigation.
// The shell installs one document keydown (capture) gated on
// isDesktopLayout(), so the phone layout never changes. While the terminal
// is focused only the session shortcuts are taken by the page — xterm's
// own custom key handler asks terminalKeyTakenByPage so the same key never
// reaches the program twice. While a text field is focused the list keys
// stay off. Everywhere else the global shortcuts and the list keys apply.

import { newReqId } from "./protocol.js";
import type { SessionItem } from "./protocol.js";
import { isInstalledApp } from "./push-view.js";
import { paintFontReadout } from "./session-bar.js";
import { isDesktopLayout, readRailCollapsed, writeRailCollapsed } from "./terminal-prefs.js";
import { TerminalSearch } from "./terminal-search.js";

/** Where the focus sits for key routing. */
export type DesktopFocus = "terminal" | "field" | "list";

/** The page actions a desktop key can trigger. Every hook is required: the
 * shell fills the ones its route cannot reach with a no-op. */
export interface DesktopKeyContext {
  /** The shell's current route. */
  route: () => string;
  /** The open terminal's buffer text for the find. */
  searchText: () => string;
  /** The side column's sessions in column order. */
  listSessions: () => SessionItem[];
  /** The open session's id, if the session route holds one. */
  openSessionId: () => string | null;
  /** Open a session through the router, like a card click. */
  openSession: (id: string) => void;
  /** Run (open) a graph, like its row click. */
  openGraph: (id: string, name: string) => void;
  /** Ask the host to pause or continue a graph by id. */
  graphControl: (id: string, action: "pause" | "continue") => void;
  /** Confirm and close the open session, like the Close session item. */
  closeOpenSession: () => void;
  /** Open the settings view, like the gear. */
  openSettings: () => void;
  /** Repaint the side column after the collapsed flag flips. */
  repaintColumn: () => void;
  /** Leave for the Overview, like the logo. */
  overview: () => void;
  /** Open the New dialog, like the + buttons. */
  newSession: () => void;
  /** Open the prompt builder in the open session. */
  openBuilder: () => void;
  /** Open the quick prompts in the open session. */
  openQuickPrompts: () => void;
  /** Switch the session tab left or right. */
  cycleTab: (dir: 1 | -1) => void;
  /** Step the terminal text size, like the zoom buttons. */
  fontStep: (delta: 1 | -1) => void;
  /** Go back one level from the current route. */
  backOneLevel: () => void;
}

/** True while xterm's hidden textarea (or its pane) holds the focus. */
export function isTerminalFocused(doc: Document = globalThis.document): boolean {
  const active = doc.activeElement;
  if (!(active instanceof HTMLElement)) {
    return false;
  }
  if (active.classList.contains("xterm-helper-textarea")) {
    return true;
  }
  return active.closest?.("#term-pane") !== null;
}

/** True while typing into a field: an input, a select, an editable box, or
 * the find bar. xterm's own textarea never counts: it is the terminal. */
export function isFieldFocused(doc: Document = globalThis.document): boolean {
  const active = doc.activeElement;
  if (!(active instanceof HTMLElement)) {
    return false;
  }
  if (active.classList.contains("xterm-helper-textarea")) {
    return false;
  }
  if (active.closest?.("[data-term-search]") !== null) {
    return true;
  }
  return (
    active.tagName === "INPUT" ||
    active.tagName === "TEXTAREA" ||
    active.tagName === "SELECT" ||
    active.isContentEditable
  );
}

/** The session shortcuts the page takes while the terminal is focused. */
export type DesktopGlobalAction =
  | "settings"
  | "toggleColumn"
  | "overview"
  | "newSession"
  | "builder"
  | "search"
  | "quick"
  | "prevSession"
  | "nextSession"
  | "prevTab"
  | "nextTab"
  | "fontIn"
  | "fontOut"
  | "close";

/**
 * The global shortcut for a key event, or null when the key is not one.
 * F5 names the quick prompts only on the session route: everywhere else
 * the browser reloads as it does. Ctrl+N works in the installed app; a
 * normal tab cannot deliver it, so Alt+N starts a session there.
 */
export function matchDesktopGlobal(
  ev: KeyboardEvent,
  opts: { installed: boolean; route: string },
): DesktopGlobalAction | null {
  if (ev.metaKey) {
    return null;
  }
  const key = ev.key;
  const ctrl = ev.ctrlKey;
  const alt = ev.altKey;
  const shift = ev.shiftKey;
  const session = opts.route === "session";
  if (key === "F1" && !ctrl && !alt && !shift) {
    return "settings";
  }
  if (key === "F2" && !ctrl && !alt && !shift) {
    return "toggleColumn";
  }
  if (key === "F10" && !ctrl && !alt && !shift) {
    return "overview";
  }
  if (key === "F4" && !ctrl && !alt && !shift && session) {
    return "close";
  }
  if (key === "F5" && !ctrl && !alt && !ev.metaKey) {
    return session ? "quick" : null;
  }
  if ((key === "ArrowUp" || key === "ArrowDown") && shift && !ctrl && !alt) {
    return key === "ArrowUp" ? "prevSession" : "nextSession";
  }
  if ((key === "ArrowLeft" || key === "ArrowRight") && shift && !ctrl && !alt && session) {
    return key === "ArrowLeft" ? "prevTab" : "nextTab";
  }
  const lower = key.toLowerCase();
  if (lower === "n" && !shift) {
    if ((ctrl && !alt && opts.installed) || (alt && !ctrl)) {
      return "newSession";
    }
    return null;
  }
  if (!ctrl || alt || !session) {
    return null;
  }
  if ((lower === "b" || lower === "f") && !shift) {
    return lower === "b" ? "builder" : "search";
  }
  // Ctrl with plus grows the glyphs and Ctrl with minus shrinks them, as
  // the zoom buttons do. Shift rides along on the plus (it is Shift+= on
  // a US keyboard), and the numpad names its own keys.
  if (key === "+" || key === "=" || key === "Add") {
    return "fontIn";
  }
  if (key === "-" || key === "_" || key === "Subtract") {
    return "fontOut";
  }
  return null;
}

/**
 * True when the page takes a key pressed with the terminal focused, so
 * xterm's custom key handler must return false and keep the bytes back.
 * The route is always the session route here: the terminal only exists
 * on it, so the session-only shortcuts always apply.
 */
export function terminalKeyTakenByPage(ev: KeyboardEvent): boolean {
  if (!isDesktopLayout()) {
    return false;
  }
  return matchDesktopGlobal(ev, { installed: isInstalledApp(), route: "session" }) !== null;
}

/** The list keys, taken only with no terminal and no field focused. */
export type DesktopListAction =
  | "movePrev"
  | "moveNext"
  | "open"
  | "newSession"
  | "runGraph"
  | "pauseGraph"
  | "continueGraph"
  | "delete"
  | "back";

/** The list key for an event with the focus outside terminal and fields. */
export function matchDesktopList(ev: KeyboardEvent): DesktopListAction | null {
  if (ev.ctrlKey || ev.altKey || ev.metaKey) {
    return null;
  }
  switch (ev.key) {
    case "j":
    case "J":
    case "ArrowDown":
      return ev.shiftKey && ev.key.startsWith("Arrow") ? null : "moveNext";
    case "k":
    case "K":
    case "ArrowUp":
      return ev.shiftKey && ev.key.startsWith("Arrow") ? null : "movePrev";
    case "Enter":
      return "open";
    case "n":
    case "N":
      return "newSession";
    case "r":
    case "R":
      return "runGraph";
    case "p":
    case "P":
      return "pauseGraph";
    case "c":
    case "C":
      return "continueGraph";
    case "d":
    case "D":
      return "delete";
    case "Escape":
      return "back";
    default:
      return null;
  }
}

/** The keyboard-navigable items: buttons the renderers mark data-listix. */
const ITEM_SELECTOR = "[data-listix]";

/** Visible list roots in document order. */
function listRoots(doc: Document): HTMLElement[] {
  const roots: HTMLElement[] = [];
  for (const el of doc.querySelectorAll("[data-listix-root]")) {
    if (el instanceof HTMLElement && el.getClientRects().length > 0) {
      roots.push(el);
    }
  }
  return roots;
}

/** The root holding the focus, else the first visible one. */
function activeRoot(doc: Document): HTMLElement | null {
  const roots = listRoots(doc);
  if (roots.length === 0) {
    return null;
  }
  const focused = doc.activeElement;
  if (focused instanceof HTMLElement) {
    for (const root of roots) {
      if (root.contains(focused)) {
        return root;
      }
    }
  }
  return roots[0] ?? null;
}

/** Visible items of one root, in DOM order. */
function rootItems(root: HTMLElement): HTMLElement[] {
  const items: HTMLElement[] = [];
  for (const el of root.querySelectorAll(ITEM_SELECTOR)) {
    if (el instanceof HTMLElement && el.getClientRects().length > 0) {
      items.push(el);
    }
  }
  return items;
}

/** The selection, kept module-wide so it survives repaints and blurs. */
let selectedKey: string | null = null;

/** Mark one item selected (and nothing else in the document). */
export function markSelected(el: HTMLElement | null, doc: Document = globalThis.document): void {
  for (const prev of doc.querySelectorAll(`${ITEM_SELECTOR}[data-selected]`)) {
    prev.removeAttribute("data-selected");
  }
  if (el !== null) {
    el.setAttribute("data-selected", "true");
    selectedKey = el.getAttribute("data-listix");
  }
}

/** Move the selection one step with wraparound and focus the item. */
export function moveSelection(dir: 1 | -1, doc: Document = globalThis.document): HTMLElement | null {
  const root = activeRoot(doc);
  if (root === null) {
    return null;
  }
  const items = rootItems(root);
  if (items.length === 0) {
    return null;
  }
  let index = -1;
  const focused = doc.activeElement;
  if (focused instanceof HTMLElement && root.contains(focused)) {
    index = items.indexOf(focused.closest?.(ITEM_SELECTOR) as HTMLElement);
  }
  if (index < 0 && selectedKey !== null) {
    index = items.findIndex((el) => el.getAttribute("data-listix") === selectedKey);
  }
  const next = index < 0 ? (dir > 0 ? 0 : items.length - 1) : (index + dir + items.length) % items.length;
  const el = items[next] ?? null;
  if (el !== null) {
    markSelected(el, doc);
    el.focus();
  }
  return el;
}

/** The focused item, else the last selection if still visible. */
export function currentItem(doc: Document = globalThis.document): HTMLElement | null {
  const focused = doc.activeElement;
  if (focused instanceof HTMLElement) {
    const item = focused.closest?.(ITEM_SELECTOR);
    if (item instanceof HTMLElement && item.getClientRects().length > 0) {
      return item;
    }
  }
  if (selectedKey !== null) {
    const el = doc.querySelector(`${ITEM_SELECTOR}[data-listix="${CSS.escape(selectedKey)}"]`);
    if (el instanceof HTMLElement && el.getClientRects().length > 0) {
      return el;
    }
  }
  return null;
}

/** Split data-listix="kind:id" (entries like "overview" carry no id). */
function itemRef(el: HTMLElement): { kind: string; id: string } {
  const raw = el.getAttribute("data-listix") ?? "";
  const sep = raw.indexOf(":");
  if (sep < 0) {
    return { kind: raw, id: "" };
  }
  return { kind: raw.slice(0, sep), id: raw.slice(sep + 1) };
}

/** The column's session order: agents by name, then terminals by name. */
function orderedSessionIds(items: SessionItem[]): string[] {
  const byName = (a: SessionItem, b: SessionItem): number => a.name.localeCompare(b.name);
  return [
    ...items.filter((item) => item.kind !== "terminal").sort(byName),
    ...items.filter((item) => item.kind === "terminal").sort(byName),
  ].map((item) => item.id);
}

/** Open the neighbour of the open session in column order, if any. */
function stepSession(dir: 1 | -1, ctx: DesktopKeyContext): void {
  const ids = orderedSessionIds(ctx.listSessions());
  const open = ctx.openSessionId();
  const at = open === null ? -1 : ids.indexOf(open);
  const next = at < 0 ? (ids[0] ?? null) : (ids[(at + dir + ids.length) % ids.length] ?? null);
  if (next !== null && next !== open) {
    ctx.openSession(next);
  }
}

/** Run one global action. Every branch is one page call. */
function runGlobal(action: DesktopGlobalAction, ctx: DesktopKeyContext): void {
  switch (action) {
    case "settings":
      ctx.openSettings();
      break;
    case "toggleColumn":
      writeRailCollapsed(!readRailCollapsed());
      ctx.repaintColumn();
      break;
    case "overview":
      ctx.overview();
      break;
    case "newSession":
      ctx.newSession();
      break;
    case "builder":
      ctx.openBuilder();
      break;
    // "search" never reaches here: the caller opens the find bar it owns.
    case "quick":
      ctx.openQuickPrompts();
      break;
    case "prevSession":
      stepSession(-1, ctx);
      break;
    case "nextSession":
      stepSession(1, ctx);
      break;
    case "prevTab":
      ctx.cycleTab(-1);
      break;
    case "nextTab":
      ctx.cycleTab(1);
      break;
    case "fontIn":
      ctx.fontStep(1);
      break;
    case "fontOut":
      ctx.fontStep(-1);
      break;
    case "close":
      ctx.closeOpenSession();
      break;
  }
}

/**
 * Delete the selected file after a confirmation, or close the open
 * session the same way its Close item does. Anything else is not
 * deletable and the key does nothing.
 */
function runDelete(el: HTMLElement, ctx: DesktopKeyContext): boolean {
  const { kind, id } = itemRef(el);
  if (kind === "session") {
    if (id !== "" && id === ctx.openSessionId()) {
      ctx.closeOpenSession();
      return true;
    }
    return false;
  }
  if (kind === "file") {
    const holder = el.closest(".shelf-item");
    const control = holder?.querySelector<HTMLButtonElement>(".shelf-delete");
    if (!control) {
      return false;
    }
    const name = holder?.querySelector(".shelf-name")?.textContent?.trim() || id;
    if (globalThis.confirm(`Delete "${name}"?`) !== true) {
      return true;
    }
    control.click();
    return true;
  }
  return false;
}

/** Run one list action against the selected or focused item. */
function runList(action: DesktopListAction, ctx: DesktopKeyContext, doc: Document): boolean {
  if (action === "moveNext" || action === "movePrev") {
    return moveSelection(action === "moveNext" ? 1 : -1, doc) !== null;
  }
  if (action === "newSession") {
    ctx.newSession();
    return true;
  }
  if (action === "back") {
    if (
      doc.querySelector(".sheet-overlay") !== null ||
      doc.querySelector("#shelf-viewer") !== null ||
      doc.querySelector("#web-overlay") !== null
    ) {
      // The sheet, viewer or web overlay closes itself on Escape.
      return false;
    }
    const menu = doc.querySelector<HTMLElement>("#bar-menu-list");
    if (menu !== null && !menu.hidden) {
      doc.querySelector<HTMLElement>("#bar-menu")?.click();
      return true;
    }
    ctx.backOneLevel();
    return true;
  }
  const el = currentItem(doc);
  if (el === null) {
    return false;
  }
  const { kind, id } = itemRef(el);
  switch (action) {
    case "open":
      el.click();
      return true;
    case "runGraph":
      if (kind !== "graph" || id === "") {
        return false;
      }
      ctx.openGraph(id, el.querySelector(".graph-name")?.textContent?.trim() || id);
      return true;
    case "pauseGraph":
    case "continueGraph":
      if (kind !== "graph" || id === "") {
        return false;
      }
      ctx.graphControl(id, action === "pauseGraph" ? "pause" : "continue");
      return true;
    case "delete":
      return runDelete(el, ctx);
  }
}

/** The smallest keyboard surface the find bar exposes to the page keys. */
export interface DesktopSearch {
  readonly isOpen: boolean;
  open(): void;
  close(): void;
  dispose(): void;
}

/**
 * Route one key event. True when taken: the caller prevented the default.
 * Pure enough to unit test: the document handler passes the live search.
 */
export function handleDesktopKey(
  ev: KeyboardEvent,
  ctx: DesktopKeyContext,
  search: DesktopSearch | null,
  doc: Document = globalThis.document,
): boolean {
  if (!isDesktopLayout()) {
    return false;
  }
  const installed = isInstalledApp();
  const route = ctx.route();
  if (isTerminalFocused(doc)) {
    const global = matchDesktopGlobal(ev, { installed, route });
    if (global === null) {
      return false;
    }
    ev.preventDefault();
    if (global === "search") {
      search?.open();
    } else {
      runGlobal(global, ctx);
    }
    return true;
  }
  const inField = isFieldFocused(doc);
  const global = matchDesktopGlobal(ev, { installed, route });
  const fieldSelectionKey =
    global === "prevSession" ||
    global === "nextSession" ||
    global === "prevTab" ||
    global === "nextTab";
  // Alt combinations (Option+N is a dead key on macOS) and Shift+Arrow
  // text selection stay with the focused field.
  if (global !== null && !(inField && (ev.altKey || fieldSelectionKey))) {
    ev.preventDefault();
    if (global === "search") {
      search?.open();
    } else {
      runGlobal(global, ctx);
    }
    return true;
  }
  if (inField) {
    return false;
  }
  // The find bar stays open behind the lists: Escape closes it first.
  if (ev.key === "Escape" && search?.isOpen === true) {
    ev.preventDefault();
    search.close();
    return true;
  }
  const list = matchDesktopList(ev);
  if (list === null) {
    return false;
  }
  if (list === "open") {
    const focused = doc.activeElement;
    if (
      focused instanceof HTMLElement &&
      (focused.hasAttribute("data-listix") ||
        focused.tagName === "BUTTON" ||
        focused.tagName === "A" ||
        focused.tagName === "SUMMARY")
    ) {
      // Native controls handle Enter themselves; clicking the selection would hijack it.
      return false;
    }
  }
  const handled = runList(list, ctx, doc);
  if (handled) {
    ev.preventDefault();
  }
  return handled;
}

/**
 * Confirm and close the open session the way the Close session item does:
 * the confirm replaces the closer's arming tap, so both taps go out
 * together and the kill is sent at once.
 */
export function confirmCloseSession(route: { openName: string; tapClose(): void }): void {
  if (globalThis.confirm(`Close session "${route.openName}"?`) !== true) {
    return;
  }
  route.tapClose();
  route.tapClose();
}

/** Switch the session tab left or right through the visible bar tabs. */
export function cycleSessionTab(scope: ParentNode, dir: 1 | -1): void {
  const order = ["session", "files", "graphs", "web"] as const;
  const buttons = order
    .map(
      (tab) =>
        scope.querySelector<HTMLElement>(`#bar-tab-${tab}`) ??
        scope.querySelector<HTMLElement>(`#pane-tab-${tab}`),
    )
    .filter((button): button is HTMLElement => button !== null && !button.hidden);
  if (buttons.length === 0) {
    return;
  }
  const at = buttons.findIndex((button) => button.getAttribute("aria-selected") === "true");
  const next = buttons[(at < 0 ? 0 : at + dir + buttons.length) % buttons.length];
  next?.click();
}

/** The shell pieces the keyboard glue reads; everything is structural so
 * the shell passes its own objects straight through. */
export interface DesktopShellDeps {
  route: () => string;
  store: { list(): SessionItem[] };
  sessionRoute: {
    readonly openId: string | null;
    readonly openName: string;
    openBuilder(): void;
    openQuickPrompts(): void;
    stepFontSize(delta: 1 | -1): void;
    searchText(): string;
    tapClose(): void;
  };
  settingsRoute: { open(): void };
  graphRoute: { selectHomeTab(tab: "sessions" | "graphs" | "files"): void };
  desktopColumn: { repaint(): void };
  openNew(): void;
  openGraph(id: string, name?: string): void;
  goHome(): void;
}

/** The shell callbacks the list and session keys send through. */
export interface DesktopCallbacks {
  onOpenSession(id: string): void;
  onLeaveSession(): void;
  onGraphControl(req: string, id: string, action: "pause" | "continue"): void;
}

/** Build the page context from the shell's own objects and the app root. */
export function createDesktopKeyContext(
  shell: DesktopShellDeps,
  callbacks: DesktopCallbacks,
  root: ParentNode,
): DesktopKeyContext {
  return {
    route: () => shell.route(),
    searchText: () => shell.sessionRoute.searchText(),
    listSessions: () => shell.store.list(),
    openSessionId: () => shell.sessionRoute.openId,
    openSession: (id) => callbacks.onOpenSession(id),
    openGraph: (id, name) => shell.openGraph(id, name),
    graphControl: (id, action) => {
      callbacks.onGraphControl(newReqId(), id, action);
    },
    closeOpenSession: () => confirmCloseSession(shell.sessionRoute),
    openSettings: () => shell.settingsRoute.open(),
    repaintColumn: () => shell.desktopColumn.repaint(),
    overview: () => shell.goHome(),
    newSession: () => shell.openNew(),
    openBuilder: () => shell.sessionRoute.openBuilder(),
    openQuickPrompts: () => shell.sessionRoute.openQuickPrompts(),
    cycleTab: (dir) => {
      if (shell.route() === "session") {
        cycleSessionTab(root, dir);
      }
    },
    fontStep: (delta) => {
      shell.sessionRoute.stepFontSize(delta);
      const bar = root.querySelector<HTMLElement>("#session-bar");
      if (bar) {
        paintFontReadout(bar);
      }
    },
    backOneLevel: () => {
      if (shell.route() === "sessions") {
        shell.graphRoute.selectHomeTab("sessions");
      } else if (shell.route() === "session") {
        const sessionTab = root.querySelector<HTMLElement>("#bar-tab-session");
        if (sessionTab && sessionTab.getAttribute("aria-selected") !== "true") {
          sessionTab.click();
          return;
        }
        shell.goHome();
      } else {
        shell.goHome();
      }
    },
  };
}

/**
 * Install the computer layout's keys: one document keydown in the capture
 * phase (it runs before xterm's own), selection tracking on focusin, and
 * the find bar behind Ctrl+F. Returns the uninstaller for the shell.
 */
export function wireDesktopKeys(
  root: ParentNode,
  shell: DesktopShellDeps,
  callbacks: DesktopCallbacks,
): () => void {
  const getCtx = (): DesktopKeyContext => createDesktopKeyContext(shell, callbacks, root);
  const search = new TerminalSearch(root, () => getCtx().searchText());
  const onFocusIn = (ev: FocusEvent): void => {
    const target = ev.target;
    if (target instanceof HTMLElement && target.hasAttribute("data-listix")) {
      markSelected(target);
    }
  };
  const onKeyDown = (ev: KeyboardEvent): void => {
    handleDesktopKey(ev, getCtx(), search);
  };
  globalThis.document?.addEventListener("keydown", onKeyDown, true);
  globalThis.document?.addEventListener("focusin", onFocusIn);
  return () => {
    globalThis.document?.removeEventListener("keydown", onKeyDown, true);
    globalThis.document?.removeEventListener("focusin", onFocusIn);
    search.dispose();
  };
}
