// SPDX-License-Identifier: Apache-2.0
// The swipe tutorial layer: a dialog with the one line of text, an inline
// hand and arrow (no image), no Skip control, and the gesture: a tap or
// Escape closes it, a leftward swipe of at least 60 px opens graphs, and
// the disposer removes the layer and its listeners. Under reduced motion
// the stylesheet stops the hand and the edge.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWIPE_MIN } from "../src/swipe-pane.js";
import {
  isTouchScreen,
  mountTutorial,
  renderTutorial,
  SWIPE_TUTORIAL_TEXT,
} from "../src/swipe-tutorial.js";

function pointer(el: Element | null, type: "pointerdown" | "pointerup", x: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = 0;
  el?.dispatchEvent(event);
}

describe("swipe tutorial markup", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("paints a modal dialog named for the gesture with one line of text", () => {
    const dispose = mountTutorial(root, { onSwipe: () => {}, onDismiss: () => {} });
    try {
      const layer = root.querySelector<HTMLElement>("#swipe-tutorial");
      expect(layer?.getAttribute("role")).toBe("dialog");
      expect(layer?.getAttribute("aria-modal")).toBe("true");
      expect(layer?.getAttribute("aria-label")).toBe("Swipe to graphs");
      expect(layer?.querySelector(".swipe-tutorial-text")?.textContent).toBe(SWIPE_TUTORIAL_TEXT);
      expect(layer?.textContent).not.toContain("Skip");
      expect(root.querySelector("button")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("draws the hand and the arrow inline as SVG with no image", () => {
    const markup = renderTutorial();
    expect(markup).toContain('<svg class="swipe-tutorial-hand"');
    expect(markup).toContain('<svg class="swipe-tutorial-arrow"');
    expect(markup).not.toMatch(/<img|url\(/);
  });

  it("holds its band on the terminal stage, and follows it until disposed", () => {
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
      run(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("innerHeight", 640);
    root.innerHTML = `<div class="term-stage"></div>`;
    const stage = root.querySelector<HTMLElement>(".term-stage") as HTMLElement;
    let box = { top: 100, bottom: 400 };
    stage.getBoundingClientRect = () => box as DOMRect;
    const dispose = mountTutorial(root, { onSwipe: () => {}, onDismiss: () => {} });
    const layer = root.querySelector<HTMLElement>("#swipe-tutorial") as HTMLElement;
    const band = (): string[] =>
      ["--guide-top", "--guide-bottom"].map((name) => layer.style.getPropertyValue(name));
    expect(band()).toEqual(["100px", "240px"]);
    box = { top: 60, bottom: 500 };
    window.dispatchEvent(new Event("resize"));
    expect(band()).toEqual(["60px", "140px"]);
    dispose();
    box = { top: 0, bottom: 640 };
    window.dispatchEvent(new Event("resize"));
    expect(band()).toEqual(["60px", "140px"]);
  });

  it("gives the focus to the layer so the keyboard stays with it", () => {
    const dispose = mountTutorial(root, { onSwipe: () => {}, onDismiss: () => {} });
    try {
      expect(document.activeElement?.id).toBe("swipe-tutorial");
    } finally {
      dispose();
    }
  });
});

describe("swipe tutorial gesture", () => {
  let root: HTMLElement;
  let swipes: number;
  let dismisses: number;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    swipes = 0;
    dismisses = 0;
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  function mount(): () => void {
    return mountTutorial(root, {
      onSwipe: () => {
        swipes += 1;
      },
      onDismiss: () => {
        dismisses += 1;
      },
    });
  }

  it("closes on a tap anywhere", () => {
    const dispose = mount();
    try {
      const layer = root.querySelector("#swipe-tutorial");
      pointer(layer, "pointerdown", 120);
      pointer(layer, "pointerup", 120);
      expect(dismisses).toBe(1);
      expect(swipes).toBe(0);
    } finally {
      dispose();
    }
  });

  it("closes on Escape", () => {
    const dispose = mount();
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(dismisses).toBe(1);
    } finally {
      dispose();
    }
  });

  it("reports a leftward swipe of at least 60 px as a swipe", () => {
    const dispose = mount();
    try {
      const layer = root.querySelector("#swipe-tutorial");
      pointer(layer, "pointerdown", 200);
      pointer(layer, "pointerup", 200 - SWIPE_MIN);
      expect(swipes).toBe(1);
      expect(dismisses).toBe(0);
    } finally {
      dispose();
    }
  });

  it("treats a leftward move shorter than 60 px as a tap", () => {
    const dispose = mount();
    try {
      const layer = root.querySelector("#swipe-tutorial");
      pointer(layer, "pointerdown", 200);
      pointer(layer, "pointerup", 200 - SWIPE_MIN + 1);
      expect(swipes).toBe(0);
      expect(dismisses).toBe(1);
    } finally {
      dispose();
    }
  });

  it("never reports a rightward swipe as a swipe to graphs", () => {
    const dispose = mount();
    try {
      const layer = root.querySelector("#swipe-tutorial");
      pointer(layer, "pointerdown", 100);
      pointer(layer, "pointerup", 300);
      expect(swipes).toBe(0);
    } finally {
      dispose();
    }
  });

  it("removes the layer and its listeners when disposed", () => {
    const dispose = mount();
    const layer = root.querySelector("#swipe-tutorial");
    dispose();
    expect(layer?.isConnected).toBe(false);
    pointer(layer, "pointerdown", 200);
    pointer(layer, "pointerup", 100);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(swipes).toBe(0);
    expect(dismisses).toBe(0);
  });
});

describe("swipe tutorial motion and touch detection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("detects a touch screen from the coarse pointer only", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)",
    }));
    expect(isTouchScreen()).toBe(true);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(isTouchScreen()).toBe(false);
  });

  it("reports no touch screen where matchMedia is absent", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(isTouchScreen()).toBe(false);
  });

  it("stops the hand and the edge under reduced motion", () => {
    const css = readFileSync(join(process.cwd(), "apps/remote/web/src/swipe-tutorial.css"), "utf8");
    const at = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(at).toBeGreaterThanOrEqual(0);
    const block = css.slice(at);
    expect(block).toContain(".swipe-tutorial-hand,");
    expect(block).toContain(".swipe-tutorial-edge");
    expect(block).toMatch(/animation:\s*none;/);
  });
});
