// SPDX-License-Identifier: Apache-2.0
// The settings Keyboard section: every computer-layout shortcut, with the
// New key that works in the browser in use — Alt+N in a normal tab where
// the browser keeps Ctrl+N, the TUI's own Ctrl+N in the installed app.
import { describe, expect, it } from "vitest";
import {
  KEYBOARD_NEW_APP,
  KEYBOARD_NEW_TAB,
  KEYBOARD_SHORTCUTS,
  keyboardShortcutsFor,
  renderKeyboardSection,
} from "../src/settings-keyboard.js";

describe("keyboardShortcutsFor", () => {
  it("lists every computer-layout shortcut", () => {
    for (const installed of [false, true]) {
      const keys = keyboardShortcutsFor(installed).map((row) => row.keys);
      for (const expected of [
        "F1",
        "F2",
        "F4",
        "F5",
        "F10",
        "Ctrl+B",
        "Ctrl+F",
        "Shift+Up",
        "Shift+Down",
        "Shift+Left",
        "Shift+Right",
        "Ctrl++",
        "Ctrl+-",
        "n",
        "r",
        "p",
        "c",
        "d",
        "Ctrl+Shift+C",
        "Ctrl+V",
        "Shift+Enter",
        "Ctrl+C",
        "Escape",
      ]) {
        expect(keys).toContain(expected);
      }
      expect(keyboardShortcutsFor(installed)).toHaveLength(KEYBOARD_SHORTCUTS.length);
    }
  });

  it("shows Alt+N in a tab and Ctrl+N in the installed app, never both", () => {
    const tab = keyboardShortcutsFor(false).map((row) => row.keys);
    expect(tab).toContain(KEYBOARD_NEW_TAB);
    expect(tab).not.toContain(KEYBOARD_NEW_APP);
    const app = keyboardShortcutsFor(true).map((row) => row.keys);
    expect(app).toContain(KEYBOARD_NEW_APP);
    expect(app).not.toContain(KEYBOARD_NEW_TAB);
  });
});

describe("renderKeyboardSection", () => {
  it("marks the tab and the app variants apart", () => {
    const tab = renderKeyboardSection(false);
    expect(tab).toContain('id="settings-keyboard"');
    expect(tab).toContain('data-mode="tab"');
    expect(tab).toContain(KEYBOARD_NEW_TAB);
    expect(tab).not.toContain(KEYBOARD_NEW_APP);
    const app = renderKeyboardSection(true);
    expect(app).toContain('data-mode="app"');
    expect(app).toContain(KEYBOARD_NEW_APP);
    expect(app).not.toContain(KEYBOARD_NEW_TAB);
  });

  it("renders every shortcut as a list row with its keys", () => {
    const html = renderKeyboardSection(false);
    expect(html).toContain('aria-label="Keyboard"');
    for (const row of keyboardShortcutsFor(false)) {
      expect(html).toContain(row.action);
      expect(html).toContain(`<kbd>${row.keys}</kbd>`);
    }
  });
});
