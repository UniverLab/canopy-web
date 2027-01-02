// SPDX-License-Identifier: Apache-2.0
// The key-routing predicates the terminal needs: which keys the page takes
// while the terminal is focused. It rides the computer chunk beside the
// keys — the terminal fetches it lazily on the computer layout, and the
// phone never requests it.

import { isInstalledApp } from "./push-view.js";
import { isDesktopLayout } from "./terminal-prefs.js";

/** Where the focus sits for key routing. */
export type DesktopFocus = "terminal" | "field" | "list";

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
