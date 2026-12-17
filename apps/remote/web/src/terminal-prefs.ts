// SPDX-License-Identifier: Apache-2.0
// Per-device terminal preferences. The key bar is shown on touch by default
// and hidden under a fine pointer; a tap on the Keys switch remembers the
// choice. The terminal width is per session: each session remembers the
// slider's columns on this device. Every storage access is guarded: Safari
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

export const CONTROL_WIDTH_KEY_PREFIX = "canopy.remote.term.controlWidth.";
export const CONTROL_WIDTH_STEP = 5;
/** The slider width on a phone with nothing remembered yet. */
export const PHONE_DEFAULT_COLS = 50;

export function controlWidthKey(sessionId: string): string {
  return `${CONTROL_WIDTH_KEY_PREFIX}${sessionId}`;
}

/**
 * The remembered slider width in columns, or null when never set. A stored
 * value outside the slider's range clamps into it and snaps to the slider
 * step, so an old stop still lands on the slider; only an unparseable
 * value reads null. The range is the phone's 40..120 unless the caller
 * passes a wide screen's higher maximum.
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
