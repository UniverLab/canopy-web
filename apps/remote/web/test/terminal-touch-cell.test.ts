// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { bindPointerCorrection, unscalePointer } from "../src/terminal-touch-cell.js";

// A scope whose screen box sits at left 100, top 50.
function scopeAt(left: number, top: number): Element {
  return {
    querySelector: () => null,
    getBoundingClientRect: () =>
      ({ left, top, right: left, bottom: top, width: 0, height: 0, x: left, y: top }) as DOMRect,
  } as unknown as Element;
}

const scope = scopeAt(100, 50);

describe("unscalePointer", () => {
  it("is the identity at scale 1, the desktop layout", () => {
    expect(unscalePointer(200, 150, scope, 1)).toEqual({ x: 200, y: 150 });
  });

  it("halves the offset at scale 0.5", () => {
    expect(unscalePointer(200, 150, scope, 0.5)).toEqual({ x: 300, y: 250 });
  });

  it("unscales at a fractional fit scale", () => {
    const point = unscalePointer(133, 83, scope, 0.33);
    expect(point.x).toBeCloseTo(100 + 33 / 0.33, 9);
    expect(point.y).toBeCloseTo(50 + 33 / 0.33, 9);
  });

  it("pins the box's corners at any scale", () => {
    expect(unscalePointer(100, 50, scope, 0.5)).toEqual({ x: 100, y: 50 });
    expect(unscalePointer(100, 50, scope, 0.33)).toEqual({ x: 100, y: 50 });
  });

  it("is the identity for a missing or degenerate scale", () => {
    for (const scale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(unscalePointer(200, 150, scope, scale)).toEqual({ x: 200, y: 150 });
    }
  });
});

describe("bindPointerCorrection", () => {
  it("passes events through untouched at scale 1", () => {
    const fit = document.createElement("div");
    fit.dataset.scale = "1";
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    fit.appendChild(screen);
    document.body.appendChild(fit);
    try {
      const seen: Event[] = [];
      screen.addEventListener("mousedown", (ev) => {
        seen.push(ev);
      });
      bindPointerCorrection(fit);
      screen.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }),
      );
      // Passed through: one dispatch, never stopped or redispatched.
      expect(seen).toHaveLength(1);
    } finally {
      fit.remove();
    }
  });

  it("lets synthetic events through even when scaled", () => {
    const fit = document.createElement("div");
    fit.dataset.scale = "0.5";
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    fit.appendChild(screen);
    document.body.appendChild(fit);
    try {
      const onMouse = vi.fn();
      screen.addEventListener("mousedown", onMouse);
      bindPointerCorrection(fit);
      screen.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }),
      );
      // Synthetic (the alternate buffer's pre-corrected wheels): one
      // dispatch, never patched.
      expect(onMouse).toHaveBeenCalledTimes(1);
      const ev = onMouse.mock.calls[0][0] as MouseEvent;
      expect(ev.clientX).toBe(10);
      expect(ev.clientY).toBe(20);
    } finally {
      fit.remove();
    }
  });

  it("patches a trusted event's client point in place when scaled", () => {
    const fit = document.createElement("div");
    fit.dataset.scale = "0.5";
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    fit.appendChild(screen);
    document.body.appendChild(fit);
    try {
      const onMouse = vi.fn();
      screen.addEventListener("mousedown", onMouse);
      bindPointerCorrection(fit);
      const ev = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        clientX: 200,
        clientY: 150,
      });
      // Dispatched events are never trusted; shadow the prototype getter
      // to stand in for a real user tap.
      Object.defineProperty(ev, "isTrusted", { value: true });
      vi.spyOn(screen, "getBoundingClientRect").mockReturnValue({
        left: 100,
        top: 50,
        right: 300,
        bottom: 250,
        width: 200,
        height: 200,
        x: 100,
        y: 50,
        toJSON: () => {},
      });
      screen.dispatchEvent(ev);
      expect(onMouse).toHaveBeenCalledTimes(1);
      const seen = onMouse.mock.calls[0][0] as MouseEvent;
      // The same event object, patched: (200,150) at scale 0.5 against
      // left 100 / top 50 unscales to (300,250).
      expect(seen).toBe(ev);
      expect(seen.clientX).toBe(300);
      expect(seen.clientY).toBe(250);
    } finally {
      fit.remove();
    }
  });
});
