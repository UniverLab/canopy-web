// SPDX-License-Identifier: Apache-2.0
// The swipe gesture and its once-only flag: a 60 px horizontal swipe
// inside 500 ms reports its direction, anything shorter, slower, more
// vertical, or started in the terminal never does, and the onboarded
// flag survives reloads while a broken store stays silent.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachSwipe,
  isOnboarded,
  ONBOARD_KEY,
  setOnboarded,
  SWIPE_MAX_MS,
  SWIPE_MIN,
  type SwipeDirection,
} from "../src/swipe-pane.js";

function pointerDown(el: HTMLElement, x: number, y: number): void {
  const event = new Event("pointerdown", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = y;
  el.dispatchEvent(event);
}

function pointerUp(el: HTMLElement, x: number, y: number): void {
  const event = new Event("pointerup", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = y;
  el.dispatchEvent(event);
}

function touchDown(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchstart", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

function touchUp(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchend", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

describe("swipe thresholds", () => {
  let root: HTMLElement;
  let seen: SwipeDirection[];
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    document.body.appendChild(root);
    seen = [];
    dispose = attachSwipe(root, (direction) => seen.push(direction));
  });

  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("names the swipe constants the gesture keeps", () => {
    expect(SWIPE_MIN).toBe(60);
    expect(SWIPE_MAX_MS).toBe(500);
  });

  it("reports a left swipe past 60 px", () => {
    pointerDown(root, 200, 100);
    pointerUp(root, 120, 100);
    expect(seen).toEqual(["left"]);
  });

  it("reports a right swipe past 60 px", () => {
    pointerDown(root, 100, 100);
    pointerUp(root, 180, 100);
    expect(seen).toEqual(["right"]);
  });

  it("ignores a swipe short of 60 px", () => {
    pointerDown(root, 100, 100);
    pointerUp(root, 140, 100);
    expect(seen).toEqual([]);
  });

  it("ignores a swipe slower than 500 ms", () => {
    pointerDown(root, 200, 100);
    vi.advanceTimersByTime(600);
    pointerUp(root, 100, 100);
    expect(seen).toEqual([]);
  });

  it("accepts a swipe at the 500 ms edge", () => {
    pointerDown(root, 200, 100);
    vi.advanceTimersByTime(500);
    pointerUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("ignores a mostly vertical scroll", () => {
    pointerDown(root, 100, 200);
    pointerUp(root, 160, 60);
    expect(seen).toEqual([]);
  });

  it("accepts a diagonal swipe wider than 1.5x its drift", () => {
    pointerDown(root, 220, 100);
    pointerUp(root, 100, 140);
    expect(seen).toEqual(["left"]);
  });

  it("ignores swipes started in the terminal", () => {
    const term = document.createElement("div");
    term.className = "xterm";
    root.appendChild(term);
    pointerDown(term, 200, 100);
    pointerUp(term, 100, 100);
    expect(seen).toEqual([]);
  });

  it("ignores swipes started in a field", () => {
    const field = document.createElement("textarea");
    root.appendChild(field);
    pointerDown(field, 200, 100);
    pointerUp(field, 100, 100);
    expect(seen).toEqual([]);
  });

  it("ignores swipes started under the opt-out", () => {
    const inner = document.createElement("div");
    inner.setAttribute("data-noswipe", "");
    root.appendChild(inner);
    pointerDown(inner, 200, 100);
    pointerUp(inner, 100, 100);
    expect(seen).toEqual([]);
  });

  it("reads the touch path with the same thresholds", () => {
    touchDown(root, 200, 100);
    touchUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("ignores a slow touch swipe", () => {
    touchDown(root, 200, 100);
    vi.advanceTimersByTime(800);
    touchUp(root, 100, 100);
    expect(seen).toEqual([]);
  });

  it("stops reporting after the disposer runs", () => {
    dispose();
    pointerDown(root, 200, 100);
    pointerUp(root, 100, 100);
    expect(seen).toEqual([]);
  });
});

describe("onboarded flag", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("starts false and persists once set", () => {
    expect(isOnboarded()).toBe(false);
    setOnboarded();
    expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
    expect(isOnboarded()).toBe(true);
  });

  it("survives a corrupt store without throwing", () => {
    const broken: Storage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      get length() {
        return 0;
      },
    };
    expect(isOnboarded(broken)).toBe(false);
    expect(() => setOnboarded(broken)).not.toThrow();
  });
});
