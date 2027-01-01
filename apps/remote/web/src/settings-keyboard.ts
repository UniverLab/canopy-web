// SPDX-License-Identifier: Apache-2.0
// The settings view's Keyboard section on the computer layout: every
// shortcut of that layout with the keys that work in the browser in use
// at that moment. A normal browser tab cannot take Ctrl+N (the browser
// keeps it for a new window), so the list shows Alt+N there; the
// installed app keeps no browser chrome, so the TUI's own Ctrl+N shows.

import { esc } from "./sheet.js";

/** One shortcut: what it does and the keys that do it here. */
export interface KeyboardShortcut {
  action: string;
  keys: string;
}

/** The New shortcut in a normal browser tab: the browser keeps Ctrl+N. */
export const KEYBOARD_NEW_TAB = "Alt+N";

/** The New shortcut in the installed app: the TUI's own key. */
export const KEYBOARD_NEW_APP = "Ctrl+N";

/** The computer layout's shortcuts with the tab's New key. */
export const KEYBOARD_SHORTCUTS: readonly KeyboardShortcut[] = [
  { action: "New session", keys: KEYBOARD_NEW_TAB },
  { action: "Copy selection", keys: "Ctrl+Shift+C" },
  { action: "Paste", keys: "Ctrl+V" },
  { action: "New line", keys: "Shift+Enter" },
  { action: "Interrupt", keys: "Ctrl+C" },
  { action: "Close dialog", keys: "Escape" },
];

/** Every shortcut with the New key that works here: installed or tab. */
export function keyboardShortcutsFor(installed: boolean): KeyboardShortcut[] {
  const keys = installed ? KEYBOARD_NEW_APP : KEYBOARD_NEW_TAB;
  return [
    { action: "New session", keys },
    { action: "Copy selection", keys: "Ctrl+Shift+C" },
    { action: "Paste", keys: "Ctrl+V" },
    { action: "New line", keys: "Shift+Enter" },
    { action: "Interrupt", keys: "Ctrl+C" },
    { action: "Close dialog", keys: "Escape" },
  ];
}

/**
 * The Keyboard section: the installed app's own key under data-mode
 * "app", the tab's equivalent under "tab". No Ctrl+N in a tab, no Alt+N
 * in the app.
 */
export function renderKeyboardSection(installed: boolean): string {
  const mode = installed ? "app" : "tab";
  const rows = keyboardShortcutsFor(installed)
    .map(
      (shortcut) =>
        `<li><span>${esc(shortcut.action)}</span><kbd>${esc(shortcut.keys)}</kbd></li>`,
    )
    .join("");
  return (
    `<section class="settings-section settings-keyboard" aria-label="Keyboard" ` +
    `id="settings-keyboard" data-mode="${mode}">` +
    `<h3>Keyboard</h3>` +
    `<ul class="keyboard-list">${rows}</ul>` +
    `</section>`
  );
}
