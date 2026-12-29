// SPDX-License-Identifier: Apache-2.0
// One-shot latching modifiers for the key bar: tapping Ctrl or Shift arms
// it, the next key (from the bar or the phone keyboard) goes out with the
// modifier, then the latch releases. Tapping the latch again releases it
// without sending. Pure module: no DOM, no network.

export interface ModifierState {
  ctrl: boolean;
  shift: boolean;
}

export const NO_MODIFIERS: ModifierState = { ctrl: false, shift: false };

export class ModifierLatches {
  private ctrlLatched = false;
  private shiftLatched = false;

  get ctrl(): boolean {
    return this.ctrlLatched;
  }

  get shift(): boolean {
    return this.shiftLatched;
  }

  get hasLatch(): boolean {
    return this.ctrlLatched || this.shiftLatched;
  }

  snapshot(): ModifierState {
    return { ctrl: this.ctrlLatched, shift: this.shiftLatched };
  }

  toggleCtrl(): boolean {
    this.ctrlLatched = !this.ctrlLatched;
    return this.ctrlLatched;
  }

  toggleShift(): boolean {
    this.shiftLatched = !this.shiftLatched;
    return this.shiftLatched;
  }

  release(): void {
    this.ctrlLatched = false;
    this.shiftLatched = false;
  }
}

const ARROW_FINAL: Record<string, number> = { up: 0x41, down: 0x42, right: 0x43, left: 0x44 };
const HOME_END_FINAL: Record<string, number> = { home: 0x48, end: 0x46 };

// xterm modify-keys code: 2 is shift, 5 is ctrl, 6 is both.
function xtermModifier(mods: ModifierState): number {
  return mods.ctrl && mods.shift ? 0x36 : mods.ctrl ? 0x35 : 0x32;
}

function arrowBytes(id: string, mods: ModifierState): Uint8Array | null {
  const fin = ARROW_FINAL[id];
  if (fin === undefined) {
    return null;
  }
  if (!mods.ctrl && !mods.shift) {
    return new Uint8Array([0x1b, 0x5b, fin]);
  }
  return new Uint8Array([0x1b, 0x5b, 0x31, 0x3b, xtermModifier(mods), fin]);
}

// Home and End: ESC [ H / F, or ESC O H / F while the program has application
// cursor keys on (DECCKM). A latch always sends the xterm modifier form.
function homeEndBytes(id: string, mods: ModifierState, appCursor: boolean): Uint8Array | null {
  const fin = HOME_END_FINAL[id];
  if (fin === undefined) {
    return null;
  }
  if (!mods.ctrl && !mods.shift) {
    return new Uint8Array([0x1b, appCursor ? 0x4f : 0x5b, fin]);
  }
  return new Uint8Array([0x1b, 0x5b, 0x31, 0x3b, xtermModifier(mods), fin]);
}

// Enter with a latch: ESC CR, the bytes canopy's own terminal sends for a
// modified Enter, so an agent starts a new line instead of submitting.
function enterBytes(mods: ModifierState): Uint8Array {
  return mods.ctrl || mods.shift ? new Uint8Array([0x1b, 0x0d]) : new Uint8Array([0x0d]);
}

// The bar key with the latch applied. Esc is unaffected by the modifiers;
// Enter with either latch starts a new line; Tab with Shift is back-tab; Backspace sends DEL, or BS with
// Ctrl latched (Shift is ignored); arrows carry the xterm modifier.
// Modifier keys themselves have no bytes (the shell toggles the latch).
// `appCursor` is the session's DECCKM state; it only changes plain Home/End.
export function keyBytesWithModifiers(
  id: string,
  mods: ModifierState,
  appCursor = false,
): Uint8Array {
  const arrow = arrowBytes(id, mods);
  if (arrow) {
    return arrow;
  }
  const homeEnd = homeEndBytes(id, mods, appCursor);
  if (homeEnd) {
    return homeEnd;
  }
  if (id === "esc") {
    return new Uint8Array([0x1b]);
  }
  if (id === "enter") {
    return enterBytes(mods);
  }
  if (id === "backspace") {
    return mods.ctrl ? new Uint8Array([0x08]) : new Uint8Array([0x7f]);
  }
  if (id === "tab") {
    return mods.shift ? new Uint8Array([0x1b, 0x5b, 0x5a]) : new Uint8Array([0x09]);
  }
  return new Uint8Array([]);
}

// The bytes xterm generates by itself, through the same onData as typed
// text: focus reports, cursor position replies, device attribute replies
// and mouse reports. These are never the user typing, so they must never
// apply or consume a latch. A lone ESC, arrows and other keys are input,
// not reports.
export function isTerminalReport(text: string): boolean {
  if (text === "\x1b[I" || text === "\x1b[O") {
    return true;
  }
  // X10 mouse: ESC[M followed by three bytes (button, x, y).
  if (text.length === 6 && text.startsWith("\x1b[M")) {
    return true;
  }
  if (!text.startsWith("\x1b[")) {
    return false;
  }
  // Past the ESC[ prefix the body is plain ASCII: cursor position
  // replies, device attribute replies and SGR mouse reports.
  const body = text.slice(2);
  return (
    /^\d+;\d+R$/.test(body) ||
    /^\?[0-9;]*c$/.test(body) ||
    /^>[0-9;]*c$/.test(body) ||
    /^<[0-9;]+[Mm]$/.test(body)
  );
}

// Phone-keyboard text with the latch applied. A latched Ctrl turns a
// single letter into its control byte (a→0x01 … z→0x1a, either case,
// so an autocapitalized letter still works) and "[" into ESC; anything
// else goes out unchanged. With Shift latched and Ctrl not, a single
// lowercase letter goes out uppercase — the phone keyboard knows nothing
// of our latch. Its Enter with either latch starts a new line, as the
// bar's does. Ctrl keeps precedence. The caller releases the latch
// after any input, modified or not.
export function textBytesWithModifiers(text: string, mods: ModifierState): Uint8Array {
  if (text === "\r") {
    return enterBytes(mods);
  }
  if (mods.ctrl && text.length === 1) {
    const ch = text[0] as string;
    if (ch === "[") {
      return new Uint8Array([0x1b]);
    }
    const lower = ch.toLowerCase();
    if (lower >= "a" && lower <= "z") {
      return new Uint8Array([lower.charCodeAt(0) - 0x60]);
    }
  }
  if (!mods.ctrl && mods.shift && text.length === 1) {
    const ch = text[0] as string;
    if (ch >= "a" && ch <= "z") {
      return new Uint8Array([ch.charCodeAt(0) - 0x20]);
    }
  }
  return new TextEncoder().encode(text);
}

// xterm's binary string (one byte per char, e.g. an X10 mouse report) to
// its bytes. TextEncoder would mangle bytes above 127 into UTF-8.
export function binaryBytes(data: string): Uint8Array {
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    bytes[i] = data.charCodeAt(i) & 0xff;
  }
  return bytes;
}
