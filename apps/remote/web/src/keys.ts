// SPDX-License-Identifier: Apache-2.0
// The key bar under the terminal: the keys a phone keyboard lacks.
// Esc, Tab, Home, End, the arrows, Backspace and Enter send their bytes;
// Ctrl and Shift are one-shot latching modifiers (see modifiers.ts) with
// no bytes of their own. Esc, Home, End, Ctrl and Shift stay words — a
// phone reader knows them — while Tab, the arrows, Backspace and Enter wear
// their Lucide icon. Left and Right are a tap, a repeat or a slide (see
// keybar-arrows.ts), so they carry no click. An armed latch is a filled
// teal button: no indicator, icon or text marks it. Rendering is plain
// buttons; the bytes table is exported so the session layer and the tests
// share one definition.

import { type ArrowDir } from "./arrow-slide.js";
import { attachArrowGesture, type ArrowSend } from "./keybar-arrows.js";
import { attachHoldRepeat } from "./keybar-hold.js";
import { icon, type RemoteIconName } from "./icons-dom.js";
import type { ModifierState } from "./modifiers.js";

export interface KeyDef {
  /** Stable id used in tests and selectors. */
  id: string;
  label: string;
  ariaLabel: string;
  bytes: readonly number[];
  /** The key drawn as an icon instead of the word in `label`. */
  icon?: RemoteIconName;
}

export const KEY_DEFS: readonly KeyDef[] = [
  { id: "esc", label: "Esc", ariaLabel: "Escape", bytes: [0x1b] },
  { id: "ctrl", label: "Ctrl", ariaLabel: "Control", bytes: [] },
  { id: "shift", label: "Shift", ariaLabel: "Shift", bytes: [] },
  { id: "tab", label: "", ariaLabel: "Tab", bytes: [0x09], icon: "arrowRightToLine" },
  { id: "left", label: "", ariaLabel: "Arrow left", bytes: [0x1b, 0x5b, 0x44], icon: "arrowLeft" },
  { id: "up", label: "", ariaLabel: "Arrow up", bytes: [0x1b, 0x5b, 0x41], icon: "arrowUp" },
  { id: "down", label: "", ariaLabel: "Arrow down", bytes: [0x1b, 0x5b, 0x42], icon: "arrowDown" },
  { id: "right", label: "", ariaLabel: "Arrow right", bytes: [0x1b, 0x5b, 0x43], icon: "arrowRight" },
  { id: "backspace", label: "", ariaLabel: "Backspace", bytes: [0x7f], icon: "deleteLeft" },
  { id: "enter", label: "", ariaLabel: "Enter", bytes: [0x0d], icon: "cornerDownLeft" },
  { id: "home", label: "Home", ariaLabel: "Home", bytes: [0x1b, 0x5b, 0x48] },
  { id: "end", label: "End", ariaLabel: "End", bytes: [0x1b, 0x5b, 0x46] },
];

export function isLatchKey(id: string): boolean {
  return id === "ctrl" || id === "shift";
}

/** First row of the key bar: Esc, Tab, Home, Up, End, Backspace. */
export const ROW1_ORDER: readonly string[] = ["esc", "tab", "home", "up", "end", "backspace"];

/** Second row of the key bar: Shift, Ctrl, Left, Down, Right, Enter. */
export const ROW2_ORDER: readonly string[] = ["shift", "ctrl", "left", "down", "right", "enter"];

const ARROW_IDS: readonly string[] = ["left", "right"];

/** Every key id in bar order: row 1 then row 2. */
export const BAR_ORDER: readonly string[] = [...ROW1_ORDER, ...ROW2_ORDER];

export function keyBytes(def: KeyDef): Uint8Array {
  return new Uint8Array(def.bytes);
}

export function keyById(id: string): KeyDef | null {
  return KEY_DEFS.find((def) => def.id === id) ?? null;
}

/** One icon in a key: hidden from readers, the button carries the name. */
function iconSlot(name: RemoteIconName): HTMLElement {
  const slot = document.createElement("span");
  slot.className = "icon-slot";
  slot.setAttribute("aria-hidden", "true");
  slot.innerHTML = icon(name);
  return slot;
}

/** A key button; `onKey` null leaves it without a click (the arrows). */
function keyButton(def: KeyDef, onKey: ((def: KeyDef) => void) | null): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = def.icon === undefined ? "key" : "key key-icon";
  button.dataset.key = def.id;
  button.setAttribute("aria-label", def.ariaLabel);
  if (def.icon !== undefined) {
    button.append(iconSlot(def.icon));
  }
  if (def.label !== "") {
    button.append(document.createTextNode(def.label));
  }
  if (isLatchKey(def.id)) {
    button.setAttribute("aria-pressed", "false");
  }
  if (onKey !== null) {
    button.addEventListener("click", () => onKey(def));
  }
  return button;
}

function keyByIdOrThrow(id: string): KeyDef {
  const def = keyById(id);
  if (!def) {
    throw new Error(`missing key ${id}`);
  }
  return def;
}

/** One arrow key: its tap, repeat and slide go to `onArrow`. */
function arrowButton(def: KeyDef, onArrow: ArrowSend, disposers: Array<() => void>): HTMLElement {
  const button = keyButton(def, null);
  // The slide belongs to the key: the panes under it must not follow.
  button.dataset.noswipe = "";
  disposers.push(attachArrowGesture(button, def.id as ArrowDir, onArrow));
  return button;
}

/** Backspace: a tap sends one, holding it keeps deleting. */
function backspaceButton(
  def: KeyDef,
  onKey: (def: KeyDef) => void,
  disposers: Array<() => void>,
): HTMLElement {
  const button = keyButton(def, onKey);
  // A held finger drifts: the panes under it must not follow.
  button.dataset.noswipe = "";
  disposers.push(attachHoldRepeat(button, () => onKey(def)));
  return button;
}

/**
 * Renders the two rows of six. Ordinary keys call `onKey`; Left and Right
 * call `onArrow` from their gesture. Returns the disposer: it stops every
 * key timer and listener, so call it before the bar is replaced.
 */
export function renderKeyBar(
  bar: HTMLElement,
  onKey: (def: KeyDef) => void,
  onArrow: ArrowSend,
): () => void {
  bar.replaceChildren();
  const disposers: Array<() => void> = [];
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Terminal keys");
  // The bar must not steal xterm's focus: a mousedown default moves focus
  // off the hidden textarea and closes the phone keyboard between keys.
  // touchstart and pointerdown stay untouched — preventing those kills
  // the tap's click.
  bar.addEventListener("mousedown", (event) => event.preventDefault());
  const row1 = document.createElement("div");
  row1.className = "kc-row1";
  row1.setAttribute("role", "group");
  row1.setAttribute("aria-label", "Editing and primary keys");
  for (const id of ROW1_ORDER) {
    const def = keyByIdOrThrow(id);
    row1.appendChild(
      id === "backspace" ? backspaceButton(def, onKey, disposers) : keyButton(def, onKey),
    );
  }
  const row2 = document.createElement("div");
  row2.className = "kc-row2";
  row2.setAttribute("role", "group");
  row2.setAttribute("aria-label", "Modifiers and arrow keys");
  for (const id of ROW2_ORDER) {
    const def = keyByIdOrThrow(id);
    row2.appendChild(
      ARROW_IDS.includes(id) ? arrowButton(def, onArrow, disposers) : keyButton(def, onKey),
    );
  }
  bar.append(row1, row2);
  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}

// A latched modifier shows pressed until the next key (or a second tap)
// releases it. The shell owns the latches and calls this after each
// toggle and each consumed key; the pressed state is the whole signal.
export function updateKeyBarLatches(bar: HTMLElement, mods: ModifierState): void {
  for (const [id, latched] of [
    ["ctrl", mods.ctrl],
    ["shift", mods.shift],
  ] as const) {
    const button = bar.querySelector<HTMLButtonElement>(`button.key[data-key="${id}"]`);
    if (button) {
      button.setAttribute("aria-pressed", latched ? "true" : "false");
    }
  }
}
