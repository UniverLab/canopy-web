// SPDX-License-Identifier: Apache-2.0
// The alternate buffer's scroll count: how many wheel steps up the person
// has sent since the last time they were at the end. The latest button
// shows while the count is above zero and a tap sends that many steps back
// down. Only touch steps count; the steps a tap sends are not counted.

export class AltSteps {
  private net = 0;

  /** Steps up still pending, never negative. */
  get pending(): number {
    return this.net;
  }

  addUp(steps: number): void {
    this.net += Math.max(0, steps);
  }

  addDown(steps: number): void {
    this.net = Math.max(0, this.net - Math.max(0, steps));
  }

  clear(): void {
    this.net = 0;
  }
}

/**
 * Whether a key input is a control sequence (an arrow, a function key) rather
 * than text: those leave the count alone, only typed text returns to the end.
 */
export function isKeySequence(data: string): boolean {
  return data.startsWith("\x1b");
}
