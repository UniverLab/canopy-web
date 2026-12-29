// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTROL_WIDTH_KEY_PREFIX,
  controlWidthKey,
  DESKTOP_KEYBAR_KEY,
  isDesktopLayout,
  KEYBAR_KEY,
  PHONE_DEFAULT_COLS,
  pointerIsFine,
  readControlWidth,
  readDesktopKeyBarVisible,
  readKeyBarVisible,
  writeControlWidth,
  writeDesktopKeyBarVisible,
  writeKeyBarVisible,
} from "../src/terminal-prefs.js";

describe("key bar visibility", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("defaults visible on touch and hidden under a fine pointer", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: fine)" }));
    expect(pointerIsFine()).toBe(true);
    expect(readKeyBarVisible()).toBe(false);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(pointerIsFine()).toBe(false);
    expect(readKeyBarVisible()).toBe(true);
  });

  it("remembers the choice per device over the pointer default", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    writeKeyBarVisible(false);
    expect(localStorage.getItem(KEYBAR_KEY)).toBe("0");
    expect(readKeyBarVisible()).toBe(false);
    writeKeyBarVisible(true);
    expect(localStorage.getItem(KEYBAR_KEY)).toBe("1");
    expect(readKeyBarVisible()).toBe(true);
  });

  it("falls back to the pointer default when storage throws (private mode)", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage is blocked");
      },
    });
    try {
      expect(readKeyBarVisible()).toBe(false);
      expect(() => writeKeyBarVisible(true)).not.toThrow();
      expect(readControlWidth("smoke")).toBeNull();
      expect(() => writeControlWidth("smoke", 50)).not.toThrow();
    } finally {
      if (original) {
        Object.defineProperty(globalThis, "localStorage", original);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});

describe("control width prefs", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("keeps the width per session, null until set", () => {
    expect(readControlWidth("smoke")).toBeNull();
    writeControlWidth("smoke", 50);
    expect(localStorage.getItem(controlWidthKey("smoke"))).toBe("50");
    expect(controlWidthKey("smoke")).toBe(`${CONTROL_WIDTH_KEY_PREFIX}smoke`);
    expect(readControlWidth("smoke")).toBe(50);
    expect(readControlWidth("other")).toBeNull();
  });

  it("defaults to 60 columns", () => {
    expect(PHONE_DEFAULT_COLS).toBe(60);
  });

  it("clamps a stored width into the owned range and snaps it to the step", () => {
    // Stale stops from the old wider range clamp into it.
    for (const [stored, expected] of [
      ["20", 40],
      ["19", 40],
      ["150", 120],
      ["500", 120],
    ] as const) {
      localStorage.setItem(controlWidthKey("smoke"), stored);
      expect(readControlWidth("smoke"), stored).toBe(expected);
    }
    // Off-step stops snap to the nearest step.
    for (const [stored, expected] of [
      ["42", 40],
      ["43", 45],
      ["73", 75],
      ["118", 120],
    ] as const) {
      localStorage.setItem(controlWidthKey("smoke"), stored);
      expect(readControlWidth("smoke"), stored).toBe(expected);
    }
    // Values on the step read through unchanged.
    for (const good of ["40", "50", "75", "120"]) {
      localStorage.setItem(controlWidthKey("smoke"), good);
      expect(readControlWidth("smoke"), good).toBe(Number(good));
    }
  });

  it("reads unparseable values as null", () => {
    for (const bad of ["", "abc", "NaN"]) {
      localStorage.setItem(controlWidthKey("smoke"), bad);
      expect(readControlWidth("smoke"), bad).toBeNull();
    }
  });

  it("raises the ceiling for a wide screen's maximum", () => {
    localStorage.setItem(controlWidthKey("smoke"), "180");
    // The phone range still clamps it; the wide range keeps it.
    expect(readControlWidth("smoke")).toBe(120);
    expect(readControlWidth("smoke", 200)).toBe(180);
  });
});

describe("computer layout", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("matches a wide window with a fine pointer only", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 1024px) and (pointer: fine)",
    }));
    expect(isDesktopLayout()).toBe(true);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(isDesktopLayout()).toBe(false);
  });

  it("hides the computer key bar until ever shown, apart from the phone's", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(readDesktopKeyBarVisible()).toBe(false);
    writeKeyBarVisible(true);
    // The phone's choice leaves the computer's hidden.
    expect(readDesktopKeyBarVisible()).toBe(false);
    expect(localStorage.getItem(DESKTOP_KEYBAR_KEY)).toBeNull();
    writeDesktopKeyBarVisible(true);
    expect(localStorage.getItem(DESKTOP_KEYBAR_KEY)).toBe("1");
    expect(readDesktopKeyBarVisible()).toBe(true);
    // And back: the computer's choice leaves the phone's alone.
    expect(localStorage.getItem(KEYBAR_KEY)).toBe("1");
    expect(readKeyBarVisible()).toBe(true);
    writeDesktopKeyBarVisible(false);
    expect(readDesktopKeyBarVisible()).toBe(false);
    expect(readKeyBarVisible()).toBe(true);
  });

  it("falls back to hidden when storage throws (private mode)", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage is blocked");
      },
    });
    try {
      expect(readDesktopKeyBarVisible()).toBe(false);
      expect(() => writeDesktopKeyBarVisible(true)).not.toThrow();
    } finally {
      if (original) {
        Object.defineProperty(globalThis, "localStorage", original);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});
