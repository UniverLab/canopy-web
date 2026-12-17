// SPDX-License-Identifier: Apache-2.0
// The host's bracketed-paste mode (DECSET 2004) as the terminal view reads
// it: shells set it around readline. Split out of terminal.ts to keep the
// view a readable size. Unknown — no report seen yet — reads false, so
// pastes confirm instead of guessing.

/** Tracks DECSET/DECRST 2004 from the host's output stream. */
export class BracketedPasteTracker {
  private on = false;

  /** True while the session has bracketed paste on. */
  isOn(): boolean {
    return this.on;
  }

  // The mode reports ride the same output stream: ESC[?2004h sets the
  // mode, ESC[?2004l clears it, and the last one in the chunk wins.
  track(data: Uint8Array): void {
    let text = "";
    for (let i = 0; i < data.length; i += 1) {
      text += String.fromCharCode(data[i] ?? 0);
    }
    const on = text.lastIndexOf("\x1b[?2004h");
    const off = text.lastIndexOf("\x1b[?2004l");
    if (on === -1 && off === -1) {
      return;
    }
    this.on = on > off;
  }
}
