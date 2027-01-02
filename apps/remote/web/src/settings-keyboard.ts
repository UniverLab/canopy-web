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

/**
 * One row of the computer layout's shortcuts: the action and the key that
 * does it here. The New key differs: a normal tab cannot take Ctrl+N (the
 * browser keeps it), so the tab's row shows Alt+N while the installed app
 * shows the TUI's own Ctrl+N. Everywhere else the key matches the TUI.
 */
function keyboardRows(newKeys: string): KeyboardShortcut[] {
  return [
    { action: "Settings", keys: "F1" },
    { action: "Collapse or expand the side column", keys: "F2" },
    { action: "Previous session", keys: "Shift+Up" },
    { action: "Next session", keys: "Shift+Down" },
    { action: "Previous session tab", keys: "Shift+Left" },
    { action: "Next session tab", keys: "Shift+Right" },
    { action: "Larger terminal text", keys: "Ctrl++" },
    { action: "Smaller terminal text", keys: "Ctrl+-" },
    { action: "Close session", keys: "F4" },
    { action: "Overview", keys: "F10" },
    { action: "New session", keys: newKeys },
    { action: "Prompt builder", keys: "Ctrl+B" },
    { action: "Search in terminal", keys: "Ctrl+F" },
    { action: "Quick prompts", keys: "F5" },
    { action: "Next list item", keys: "j or Down arrow" },
    { action: "Previous list item", keys: "k or Up arrow" },
    { action: "Open selected item", keys: "Enter" },
    { action: "New session (in lists)", keys: "n" },
    { action: "Run graph", keys: "r" },
    { action: "Pause graph", keys: "p" },
    { action: "Continue graph", keys: "c" },
    { action: "Delete selected item", keys: "d" },
    { action: "Back one level, close dialog", keys: "Escape" },
    { action: "Copy selection", keys: "Ctrl+Shift+C" },
    { action: "Paste", keys: "Ctrl+V" },
    { action: "New line", keys: "Shift+Enter" },
    { action: "Interrupt", keys: "Ctrl+C" },
  ];
}

/** The computer layout's shortcuts with the tab's New key. */
export const KEYBOARD_SHORTCUTS: readonly KeyboardShortcut[] = keyboardRows(KEYBOARD_NEW_TAB);

/** Every shortcut with the New key that works here: installed or tab. */
export function keyboardShortcutsFor(installed: boolean): KeyboardShortcut[] {
  return keyboardRows(installed ? KEYBOARD_NEW_APP : KEYBOARD_NEW_TAB);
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
