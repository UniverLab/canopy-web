// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BAR_ORDER, isLatchKey, keyById, keyBytes, KEY_DEFS, renderKeyBar, ROW1_ORDER, ROW2_ORDER, updateKeyBarLatches } from "../src/keys.js";
import type { KeyDef } from "../src/keys.js";

describe("key bar bytes", () => {
  const bytesOf = (id: string): number[] => {
    const def = keyById(id);
    if (!def) {
      throw new Error(`missing key ${id}`);
    }
    return [...keyBytes(def)];
  };

  it("sends the exact base bytes", () => {
    expect(bytesOf("esc")).toEqual([0x1b]);
    expect(bytesOf("tab")).toEqual([0x09]);
    expect(bytesOf("up")).toEqual([0x1b, 0x5b, 0x41]);
    expect(bytesOf("down")).toEqual([0x1b, 0x5b, 0x42]);
    expect(bytesOf("left")).toEqual([0x1b, 0x5b, 0x44]);
    expect(bytesOf("right")).toEqual([0x1b, 0x5b, 0x43]);
    expect(bytesOf("backspace")).toEqual([0x7f]);
    expect(bytesOf("enter")).toEqual([0x0d]);
    expect(bytesOf("home")).toEqual([0x1b, 0x5b, 0x48]);
    expect(bytesOf("end")).toEqual([0x1b, 0x5b, 0x46]);
  });

  it("gives the latching modifiers no bytes of their own", () => {
    expect(bytesOf("ctrl")).toEqual([]);
    expect(bytesOf("shift")).toEqual([]);
    expect(isLatchKey("ctrl")).toBe(true);
    expect(isLatchKey("shift")).toBe(true);
    expect(isLatchKey("tab")).toBe(false);
  });

  it("reserves deleteLeft for the Backspace key alone", () => {
    expect(KEY_DEFS.filter((def) => def.icon === "deleteLeft").map((def) => def.id)).toEqual([
      "backspace",
    ]);
  });

  it("defines twelve keys in two rows of six", () => {
    expect(KEY_DEFS.map((def) => def.id)).toEqual([
      "esc",
      "ctrl",
      "shift",
      "tab",
      "left",
      "up",
      "down",
      "right",
      "backspace",
      "enter",
      "home",
      "end",
    ]);
    // Row 1: Esc, Tab, Home, Up, End, Backspace.
    // Row 2: Shift, Ctrl, Left, Down, Right, Enter.
    expect(ROW1_ORDER).toEqual(["esc", "tab", "home", "up", "end", "backspace"]);
    expect(ROW2_ORDER).toEqual(["shift", "ctrl", "left", "down", "right", "enter"]);
    expect(BAR_ORDER).toEqual([...ROW1_ORDER, ...ROW2_ORDER]);
    expect([...KEY_DEFS.map((def) => def.id)].sort()).toEqual([...BAR_ORDER].sort());
    expect(keyById("paste")).toBeNull();
    expect(keyById("home")?.ariaLabel).toBe("Home");
    expect(keyById("end")?.ariaLabel).toBe("End");
    expect(keyById("nope")).toBeNull();
    expect(keyById("ctrl-c")).toBeNull();
    expect(keyById("y")).toBeNull();
    expect(keyById("n")).toBeNull();
  });
});

describe("renderKeyBar", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders one button per key and reports presses", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    const pressed: KeyDef[] = [];
    renderKeyBar(bar, (def) => pressed.push(def), () => {});
    const buttons = [...bar.querySelectorAll<HTMLButtonElement>("button.key")];
    expect(buttons).toHaveLength(12);
    expect(buttons.map((button) => button.dataset.key)).toEqual(BAR_ORDER);
    expect(buttons[0]?.textContent).toBe("Esc");
    // Enter is the key at index 11; Left (index 8) is a gesture, not a click.
    buttons[11]?.click();
    expect(pressed.map((def) => def.id)).toEqual(["enter"]);
    expect(bar.getAttribute("role")).toBe("toolbar");
  });

  it("groups row 1 above row 2", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {}, () => {});
    const clusters = [...bar.children];
    expect(clusters.map((el) => el.className)).toEqual(["kc-row1", "kc-row2"]);
    const row1Keys = [...bar.querySelectorAll(".kc-row1 button.key")].map((button) =>
      button.getAttribute("data-key"),
    );
    expect(row1Keys).toEqual(ROW1_ORDER);
    const row2Keys = [...bar.querySelectorAll(".kc-row2 button.key")].map((button) =>
      button.getAttribute("data-key"),
    );
    expect(row2Keys).toEqual(ROW2_ORDER);
    expect(bar.querySelector('button.key[data-key="paste"]')).toBeNull();
  });

  it("lays out two six-column rows through grid areas", () => {
    const path = isAbsolute("apps/remote/web/src/keybar-clusters.css")
      ? "apps/remote/web/src/keybar-clusters.css"
      : join(process.cwd(), "apps/remote/web/src/keybar-clusters.css");
    const css = readFileSync(path, "utf8");
    expect(css).toContain("repeat(6, minmax(0, 1fr))");
    expect(css).toContain('grid-template-areas: "esc tab home up end backspace"');
    expect(css).toContain('grid-template-areas: "shift ctrl left down right enter"');
    for (const id of ROW1_ORDER) {
      expect(css, id).toContain(`.kc-row1 .key[data-key="${id}"]`);
    }
    for (const id of ROW2_ORDER) {
      expect(css, id).toContain(`.kc-row2 .key[data-key="${id}"]`);
    }
    // Every key keeps a 44 px touch target.
    expect(css).toContain("min-height: 44px");
    expect(css).toContain("min-width: 44px");
    // Paste no longer lives in the key bar.
    expect(css).not.toContain('data-key="paste"');
  });

  it("draws Tab, the arrows, Backspace and Enter as icons", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {}, () => {});
    for (const id of ["tab", "left", "up", "down", "right", "backspace", "enter"]) {
      const button = bar.querySelector<HTMLButtonElement>(`button.key[data-key="${id}"]`);
      expect(button?.textContent, id).toBe("");
      expect(button?.querySelector("svg"), id).not.toBeNull();
      expect(button?.getAttribute("aria-label"), id).not.toBe("");
    }
    // Esc, Ctrl and Shift stay words, with no indicator beside them.
    expect(bar.querySelector('button.key[data-key="esc"]')?.textContent).toBe("Esc");
    expect(bar.querySelector('button.key[data-key="ctrl"]')?.textContent).toBe("Ctrl");
    expect(bar.querySelector('button.key[data-key="shift"]')?.textContent).toBe("Shift");
  });

  it("draws no circle or dot anywhere in the key bar", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {}, () => {});
    updateKeyBarLatches(bar, { ctrl: true, shift: true });
    expect(bar.querySelector(".latch-icon")).toBeNull();
    expect(bar.querySelector('[data-icon="circle"]')).toBeNull();
    expect(bar.querySelector('[data-icon="circleDot"]')).toBeNull();
    // The latch keys stay bare words: no icon slot, no extra glyph.
    for (const id of ["ctrl", "shift"]) {
      const button = bar.querySelector<HTMLButtonElement>(`button.key[data-key="${id}"]`);
      expect(button?.querySelector("svg"), id).toBeNull();
      expect(button?.getAttribute("aria-pressed"), id).toBe("true");
    }
  });

  it("keeps mousedown from stealing xterm's focus, without touching the click", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    const pressed: KeyDef[] = [];
    renderKeyBar(bar, (def) => pressed.push(def), () => {});
    const tab = bar.querySelector<HTMLButtonElement>('button.key[data-key="tab"]');
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    tab?.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
    // The click still lands: touchstart and pointerdown are untouched.
    tab?.click();
    expect(pressed.map((def) => def.id)).toEqual(["tab"]);
  });

  it("marks the latches unpressed until the shell updates them", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {}, () => {});
    const ctrl = bar.querySelector<HTMLButtonElement>('button.key[data-key="ctrl"]');
    const shift = bar.querySelector<HTMLButtonElement>('button.key[data-key="shift"]');
    const tab = bar.querySelector<HTMLButtonElement>('button.key[data-key="tab"]');
    expect(ctrl?.getAttribute("aria-pressed")).toBe("false");
    expect(shift?.getAttribute("aria-pressed")).toBe("false");
    expect(tab?.hasAttribute("aria-pressed")).toBe(false);
    updateKeyBarLatches(bar, { ctrl: true, shift: false });
    expect(ctrl?.getAttribute("aria-pressed")).toBe("true");
    expect(shift?.getAttribute("aria-pressed")).toBe("false");
    updateKeyBarLatches(bar, { ctrl: false, shift: false });
    expect(ctrl?.getAttribute("aria-pressed")).toBe("false");
  });
});
