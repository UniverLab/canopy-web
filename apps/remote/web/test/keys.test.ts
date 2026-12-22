// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BAR_ORDER, isLatchKey, keyById, keyBytes, KEY_DEFS, LEFT_ORDER, renderKeyBar, RIGHT_ORDER, updateKeyBarLatches } from "../src/keys.js";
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
  });

  it("gives the latching modifiers no bytes of their own", () => {
    expect(bytesOf("ctrl")).toEqual([]);
    expect(bytesOf("shift")).toEqual([]);
    expect(isLatchKey("ctrl")).toBe(true);
    expect(isLatchKey("shift")).toBe(true);
    expect(isLatchKey("tab")).toBe(false);
  });

  it("defines eleven keys in bar order", () => {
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
      "paste",
    ]);
    // The bar order is the left editing cluster, the right arrow block,
    // Paste last: a drift in either cluster breaks this test.
    expect(LEFT_ORDER).toEqual(["esc", "tab", "shift", "ctrl"]);
    expect(RIGHT_ORDER).toEqual(["up", "left", "down", "right", "backspace", "enter"]);
    expect(BAR_ORDER).toEqual([...LEFT_ORDER, ...RIGHT_ORDER, "paste"]);
    expect([...KEY_DEFS.map((def) => def.id)].sort()).toEqual([...BAR_ORDER].sort());
    expect(keyById("nope")).toBeNull();
    expect(keyById("ctrl-c")).toBeNull();
    expect(keyById("y")).toBeNull();
    expect(keyById("n")).toBeNull();
  });

  it("gives the paste key no bytes and a plain word label", () => {
    expect(bytesOf("paste")).toEqual([]);
    expect(isLatchKey("paste")).toBe(false);
    const def = keyById("paste");
    expect(def?.label).toBe("Paste text");
    expect(def?.ariaLabel).toBe("Paste text");
    expect(def?.icon).toBe("clipboardPaste");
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
    renderKeyBar(bar, (def) => pressed.push(def));
    const buttons = [...bar.querySelectorAll<HTMLButtonElement>("button.key")];
    expect(buttons).toHaveLength(11);
    expect(buttons.map((button) => button.dataset.key)).toEqual(BAR_ORDER);
    expect(buttons[0]?.textContent).toBe("Esc");
    buttons[5]?.click();
    expect(pressed.map((def) => def.id)).toEqual(["left"]);
    expect(bar.getAttribute("role")).toBe("toolbar");
  });

  it("groups the left cluster before the right arrow block", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {});
    const clusters = [...bar.children];
    expect(clusters.map((el) => el.className)).toEqual(["kc-left", "kc-right"]);
    const leftKeys = [...bar.querySelectorAll(".kc-left button.key")].map((button) =>
      button.getAttribute("data-key"),
    );
    expect(leftKeys).toEqual(LEFT_ORDER);
    const rightKeys = [...bar.querySelectorAll(".kc-right button.key")].map((button) =>
      button.getAttribute("data-key"),
    );
    expect(rightKeys).toEqual([...RIGHT_ORDER, "paste"]);
  });

  it("lays the right block as an inverted T through grid areas", () => {
    const path = isAbsolute("apps/remote/web/src/keybar-clusters.css")
      ? "apps/remote/web/src/keybar-clusters.css"
      : join(process.cwd(), "apps/remote/web/src/keybar-clusters.css");
    const css = readFileSync(path, "utf8");
    // Up centered on the first row, Left/Down/Right on the second,
    // Backspace/Enter/Paste on the third: moving a key off its area
    // breaks the T and this test.
    expect(css).toContain('". up ."');
    expect(css).toContain('"left down right"');
    expect(css).toContain('"backspace enter paste"');
    for (const id of [...RIGHT_ORDER, "paste"]) {
      expect(css, id).toContain(`.kc-right .key[data-key="${id}"]`);
    }
    // Every key keeps a 44 px touch target.
    expect(css).toContain("min-height: 44px");
    expect(css).toContain("min-width: 44px");
    // On a phone the Paste cell is ~54 px at 360 px (~60 px at 390 px),
    // so the icon stacks above the two-word label instead of squeezing
    // beside it and breaking words or spilling past the right edge.
    expect(css).toContain('.keybar .kc-right .key[data-key="paste"]');
    expect(css).toContain("flex-direction: column");
    expect(css).toContain("white-space: normal");
    expect(css).not.toContain("overflow-wrap: break-word");
  });

  it("draws the paste key with its icon and words, and no latch state", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {});
    const button = bar.querySelector<HTMLButtonElement>('button.key[data-key="paste"]');
    expect(button?.querySelector("svg")).not.toBeNull();
    expect(button?.textContent).toContain("Paste text");
    expect(button?.getAttribute("aria-label")).toBe("Paste text");
    expect(button?.hasAttribute("aria-pressed")).toBe(false);
  });

  it("draws Tab, the arrows, Backspace and Enter as icons", () => {
    const bar = document.createElement("div");
    document.body.appendChild(bar);
    renderKeyBar(bar, () => {});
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
    renderKeyBar(bar, () => {});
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
    renderKeyBar(bar, (def) => pressed.push(def));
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
    renderKeyBar(bar, () => {});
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
