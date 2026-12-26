// SPDX-License-Identifier: Apache-2.0
// The host's application cursor keys mode (DECCKM, DECSET 1) as the terminal
// view reads it: full-screen programs turn it on, and then Home and End
// send ESC O H / ESC O F. Split out of terminal.ts like terminal-bracketed.ts.
// Unknown — no report seen yet — reads false: the normal ESC [ sequences.

/** Tracks DECSET/DECRST 1 from the host's output stream. */
export class AppCursorTracker {
  private on = false;

  /** True while the session has application cursor keys on. */
  isOn(): boolean {
    return this.on;
  }

  // ESC[?1h sets the mode, ESC[?1l clears it, and the last one in the chunk
  // wins. ESC[?1049h (alternate screen) is a different mode and never matches.
  track(data: Uint8Array): void {
    let text = "";
    for (let i = 0; i < data.length; i += 1) {
      text += String.fromCharCode(data[i] ?? 0);
    }
    const on = text.lastIndexOf("\x1b[?1h");
    const off = text.lastIndexOf("\x1b[?1l");
    if (on === -1 && off === -1) {
      return;
    }
    this.on = on > off;
  }
}
