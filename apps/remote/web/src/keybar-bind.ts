// SPDX-License-Identifier: Apache-2.0
// The key bar's behaviour, once for the owner's session view and the guest's
// session view: Ctrl and Shift toggle their latches, every other key goes out
// with the latch applied, and Left and Right send one arrow per gesture step
// (the first one carries the latch). Idle focus drops before each send so a
// key never opens a closed phone keyboard. The views only supply the wiring.

import { type ArrowDir } from "./arrow-slide.js";
import { dropIdleFocus } from "./phone-keyboard.js";
import { renderKeyBar, updateKeyBarLatches, type KeyDef } from "./keys.js";
import { keyBytesWithModifiers, NO_MODIFIERS, type ModifierLatches } from "./modifiers.js";

export interface KeyBarWiring {
  bar: HTMLElement;
  latches: ModifierLatches;
  /** Bytes go out through here (the host's input path). */
  send: (bytes: Uint8Array) => void;
  /** The terminal to drop idle focus from, or null when none is mounted. */
  terminal: () => { blur(): void } | null;
  /** Arms the phone keyboard after a latch is armed. */
  focusForLatch: () => void;
  /** The session's application cursor keys state (DECCKM). */
  appCursorOn: () => boolean;
  /** Runs before each key or arrow; false drops it (the guest's read-only). */
  admit: () => boolean;
}

function sendKey(wiring: KeyBarWiring, bytes: Uint8Array): void {
  const view = wiring.terminal();
  if (view) {
    dropIdleFocus(view);
  }
  wiring.send(bytes);
}

function toggleLatch(wiring: KeyBarWiring, def: KeyDef): void {
  const armed =
    def.id === "ctrl" ? wiring.latches.toggleCtrl() : wiring.latches.toggleShift();
  updateKeyBarLatches(wiring.bar, wiring.latches.snapshot());
  if (armed) {
    wiring.focusForLatch();
  }
}

function onKey(wiring: KeyBarWiring, def: KeyDef): void {
  if (!wiring.admit()) {
    return;
  }
  if (def.id === "ctrl" || def.id === "shift") {
    toggleLatch(wiring, def);
    return;
  }
  const bytes = keyBytesWithModifiers(def.id, wiring.latches.snapshot(), wiring.appCursorOn());
  releaseLatches(wiring);
  sendKey(wiring, bytes);
}

// The latch applies to a press's first arrow only; later arrows of the
// same press go out plain.
function onArrow(wiring: KeyBarWiring, dir: ArrowDir, first: boolean): void {
  if (!wiring.admit()) {
    return;
  }
  const mods = first ? wiring.latches.snapshot() : NO_MODIFIERS;
  const bytes = keyBytesWithModifiers(dir, mods);
  if (first) {
    releaseLatches(wiring);
  }
  sendKey(wiring, bytes);
}

function releaseLatches(wiring: KeyBarWiring): void {
  wiring.latches.release();
  updateKeyBarLatches(wiring.bar, wiring.latches.snapshot());
}

/** Renders and wires the key bar; the returned disposer stops its timers. */
export function bindKeyBar(wiring: KeyBarWiring): () => void {
  return renderKeyBar(
    wiring.bar,
    (def) => onKey(wiring, def),
    (dir, first) => onArrow(wiring, dir, first),
  );
}
