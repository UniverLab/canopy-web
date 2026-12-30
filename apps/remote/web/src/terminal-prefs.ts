// SPDX-License-Identifier: Apache-2.0
// Per-device terminal preferences. The key bar is shown on touch by default
// and hidden under a fine pointer; a tap on the Keys switch remembers the
// choice. The terminal width is per session: each session remembers its
// columns on this device. Every storage access is guarded: Safari
// private mode and embedded webviews throw on localStorage, and a terminal
// must still open without it.

import { OWNED_MAX_COLS, OWNED_MIN_COLS } from "./terminal-geometry.js";

export const KEYBAR_KEY = "canopy.remote.term.keybar";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** True when the primary pointer is a mouse or trackpad. */
export function pointerIsFine(): boolean {
  try {
    return (
      typeof globalThis.matchMedia === "function" &&
      globalThis.matchMedia("(pointer: fine)").matches
    );
  } catch {
    return false;
  }
}

/** True on the computer layout: a wide window with a fine pointer. */
export function isDesktopLayout(): boolean {
  try {
    return (
      typeof globalThis.matchMedia === "function" &&
      globalThis.matchMedia("(min-width: 1024px) and (pointer: fine)").matches
    );
  } catch {
    return false;
  }
}

/** Visible on touch by default; hidden under a fine pointer. */
export function defaultKeyBarVisible(): boolean {
  return !pointerIsFine();
}

/** The remembered key-bar choice, falling back to the pointer default. */
export function readKeyBarVisible(): boolean {
  try {
    const stored = storage()?.getItem(KEYBAR_KEY);
    if (stored === "1") {
      return true;
    }
    if (stored === "0") {
      return false;
    }
  } catch {
    // Fall through to the pointer default.
  }
  return defaultKeyBarVisible();
}

export function writeKeyBarVisible(value: boolean): void {
  try {
    storage()?.setItem(KEYBAR_KEY, value ? "1" : "0");
  } catch {
    // A terminal that cannot remember the toggle still works.
  }
}

// The computer layout's own key-bar choice, apart from the phone's: the
// bar starts hidden there, and the Keys button remembers into this key.
export const RAIL_KEY = "canopy.remote.rail.collapsed";
export const GUEST_RAIL_KEY = "canopy.remote.rail.collapsed.guest";

/** True on the wide panel layout: 1280 px and wider with a fine pointer. */
export function isWidePanel(): boolean {
  try {
    return (
      typeof globalThis.matchMedia === "function" &&
      globalThis.matchMedia("(min-width: 1280px) and (pointer: fine)").matches
    );
  } catch {
    return false;
  }
}

function readRail(key: string): boolean {
  try {
    return storage()?.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeRail(key: string, value: boolean): void {
  try {
    storage()?.setItem(key, value ? "1" : "0");
  } catch {
    // A rail that cannot remember its state still opens and closes.
  }
}

/** The owner's remembered rail state: open until ever collapsed. */
export function readRailCollapsed(): boolean {
  return readRail(RAIL_KEY);
}

export function writeRailCollapsed(value: boolean): void {
  writeRail(RAIL_KEY, value);
}

/** The guest's remembered rail state, apart from the owner's. */
export function readGuestRailCollapsed(): boolean {
  return readRail(GUEST_RAIL_KEY);
}

/** True once the guest has ever chosen the rail's state on this browser. */
export function guestRailChoiceStored(): boolean {
  try {
    return storage()?.getItem(GUEST_RAIL_KEY) !== null;
  } catch {
    return false;
  }
}

export function writeGuestRailCollapsed(value: boolean): void {
  writeRail(GUEST_RAIL_KEY, value);
}

export const DESKTOP_KEYBAR_KEY = "canopy.remote.term.keybar.desktop";

/** The remembered computer-layout choice: hidden until ever shown. */
export function readDesktopKeyBarVisible(): boolean {
  try {
    const stored = storage()?.getItem(DESKTOP_KEYBAR_KEY);
    if (stored === "1") {
      return true;
    }
    if (stored === "0") {
      return false;
    }
  } catch {
    // Fall through to hidden.
  }
  return false;
}

export function writeDesktopKeyBarVisible(value: boolean): void {
  try {
    storage()?.setItem(DESKTOP_KEYBAR_KEY, value ? "1" : "0");
  } catch {
    // A terminal that cannot remember the toggle still works.
  }
}

export const CONTROL_WIDTH_KEY_PREFIX = "canopy.remote.term.controlWidth.";
export const CONTROL_WIDTH_STEP = 5;
/** The width on a phone with nothing remembered yet. */
export const PHONE_DEFAULT_COLS = 60;

export function controlWidthKey(sessionId: string): string {
  return `${CONTROL_WIDTH_KEY_PREFIX}${sessionId}`;
}

/**
 * The remembered width in columns, or null when never set. A stored value
 * outside the owned range clamps into it and snaps to the width step, so
 * an old stop still lands on a step; only an unparseable value reads
 * null. The range is the phone's 40..120 unless the caller passes a wide
 * screen's higher maximum.
 */
export function readControlWidth(sessionId: string, maxCols = OWNED_MAX_COLS): number | null {
  try {
    const raw = Number.parseInt(storage()?.getItem(controlWidthKey(sessionId)) ?? "", 10);
    if (!Number.isInteger(raw)) {
      return null;
    }
    const snapped = Math.round(raw / CONTROL_WIDTH_STEP) * CONTROL_WIDTH_STEP;
    return Math.min(maxCols, Math.max(OWNED_MIN_COLS, snapped));
  } catch {
    // Fall through to null.
  }
  return null;
}

export function writeControlWidth(sessionId: string, value: number): void {
  try {
    storage()?.setItem(controlWidthKey(sessionId), String(value));
  } catch {
    // A terminal that cannot remember the width still works.
  }
}

// The owner's terminal text size on the computer layout: per browser. The
// zoom buttons step it by 1 px and the grid follows (bigger text, fewer
// columns), so the terminal always fills its panel.
export const DESKTOP_FONT_KEY = "canopy.remote.term.desktopFont";
export const DESKTOP_FONT_MIN = 9;
export const DESKTOP_FONT_MAX = 28;

/** The remembered computer-layout size in px, or null when never set. */
export function readDesktopFontSize(): number | null {
  try {
    const raw = Number.parseInt(storage()?.getItem(DESKTOP_FONT_KEY) ?? "", 10);
    if (Number.isInteger(raw)) {
      return Math.min(DESKTOP_FONT_MAX, Math.max(DESKTOP_FONT_MIN, raw));
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

export function writeDesktopFontSize(px: number): void {
  try {
    storage()?.setItem(DESKTOP_FONT_KEY, String(px));
  } catch {
    // A terminal that cannot remember the size still works.
  }
}

// A guest's own terminal text size: per browser, never per session, and
// never sent anywhere — the columns and rows stay the host's. The zoom
// buttons step it by 1 px; the first open fits the host's columns.
export const GUEST_FONT_KEY = "canopy.remote.term.guestFont";
export const GUEST_FONT_MIN = 8;
export const GUEST_FONT_MAX = 28;
/** The largest first-open size: every larger size would scroll sideways. */
export const GUEST_FONT_FIT_MAX = 16;
/** The text size when nothing is remembered yet. */
export const GUEST_FONT_DEFAULT = 14;

/** The remembered guest size in px, or null when never set or unreadable. */
export function readGuestFontSize(): number | null {
  try {
    const raw = Number.parseInt(storage()?.getItem(GUEST_FONT_KEY) ?? "", 10);
    if (!Number.isInteger(raw)) {
      return null;
    }
    return Math.min(GUEST_FONT_MAX, Math.max(GUEST_FONT_MIN, raw));
  } catch {
    // Fall through to null.
  }
  return null;
}

export function writeGuestFontSize(value: number): void {
  try {
    const clamped = Math.min(GUEST_FONT_MAX, Math.max(GUEST_FONT_MIN, Math.round(value)));
    storage()?.setItem(GUEST_FONT_KEY, String(clamped));
  } catch {
    // A terminal that cannot remember the size still works.
  }
}

/**
 * The largest size from 8 to 16 px at which all the host's columns fit the
 * panel width, else 8. `measureCell` names the width of one cell at a size;
 * the caller measures it (canvas or layout), the tests stub it.
 */
export function fitGuestFontSize(
  panePx: number,
  cols: number,
  measureCell: (px: number) => number,
): number {
  if (!(panePx > 0) || !(cols > 0)) {
    return GUEST_FONT_MIN;
  }
  for (let px = GUEST_FONT_FIT_MAX; px >= GUEST_FONT_MIN; px -= 1) {
    let cell = 0;
    try {
      cell = measureCell(px);
    } catch {
      return GUEST_FONT_MIN;
    }
    if (cell > 0 && cell * cols <= panePx) {
      return px;
    }
  }
  return GUEST_FONT_MIN;
}
