// SPDX-License-Identifier: Apache-2.0
// Schedules bounded ICE restarts when a peer gets an answer but selects no
// candidate pair in time. Single-use per HostPeer attempt.

export const ICE_RESTART_DELAY_MS = 6000;
export const ICE_RESTART_MAX = 2;

export function isPairedState(state: string): boolean {
  return state === "connected" || state === "completed";
}

export class IceRestartController {
  private readonly onRestart: () => void;
  private readonly onExhausted?: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private count = 0;
  private done = false;

  constructor(onRestart: () => void, onExhausted?: () => void) {
    this.onRestart = onRestart;
    this.onExhausted = onExhausted;
  }

  get stopped(): boolean {
    return this.done;
  }

  onAnswerApplied(): void {
    if (this.done) {
      return;
    }
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.done) {
        return;
      }
      if (this.count < ICE_RESTART_MAX) {
        this.count += 1;
        this.onRestart();
      } else {
        this.done = true;
        this.onExhausted?.();
      }
    }, ICE_RESTART_DELAY_MS);
  }

  markPaired(): void {
    this.stop();
  }

  stop(): void {
    this.done = true;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
