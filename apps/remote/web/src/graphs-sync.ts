// SPDX-License-Identifier: Apache-2.0
// Keeps the Graphs list current while it is on the screen. One `graphs`
// request is in flight at most; it is asked again 10 s after each reply,
// and a request with no reply in 15 s counts as failed. Nothing goes out
// while the list is off the screen, the page is hidden or the host is not
// connected. The sync dot reads `view()`: pulsing while a request is in
// progress (at least 400 ms), and failed until the next good reply.

const REFRESH_MS = 10_000;
const DEADLINE_MS = 15_000;
const MIN_PULSE_MS = 400;

type Timer = ReturnType<typeof globalThis.setTimeout>;

/** What the sync dot shows: its pulse and its failure colour. */
export interface SyncView {
  pulsing: boolean;
  failed: boolean;
}

export const IDLE_SYNC_VIEW: SyncView = { pulsing: false, failed: false };

export interface GraphsSyncDeps {
  /** Sends the `graphs` request; false when the frame could not go out. */
  send: () => boolean;
  /** True while the Graphs list is on the screen. */
  onScreen: () => boolean;
  /** The view changed: the sync dot repaints. */
  onChange: () => void;
}

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

export class GraphsSync {
  private readonly deps: GraphsSyncDeps;
  private linked = false;
  /** True from a sent request until its reply, its deadline or a drop. */
  private inFlight = false;
  private sentAt = 0;
  private pulsing = false;
  private failed = false;
  private deadline: Timer | null = null;
  private nextTimer: Timer | null = null;
  private pulseTimer: Timer | null = null;

  constructor(deps: GraphsSyncDeps) {
    this.deps = deps;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibility);
    }
  }

  view(): SyncView {
    return { pulsing: this.pulsing, failed: this.failed };
  }

  /** The host link came up or went down. */
  setLinked(linked: boolean): void {
    this.linked = linked;
    this.refresh();
  }

  /** Ask now if the list is active and nothing is in flight. */
  refresh(): void {
    if (!this.active()) {
      this.stop();
      return;
    }
    if (this.inFlight) {
      return;
    }
    this.clearNext();
    if (this.deps.send()) {
      this.start();
    } else {
      this.scheduleNext();
    }
  }

  /** The first `graphs` reply ends the request in progress, whatever its req. */
  reply(): void {
    const elapsed = Date.now() - this.sentAt;
    const wasInFlight = this.inFlight;
    this.inFlight = false;
    this.failed = false;
    this.clearDeadline();
    this.scheduleNext();
    if (wasInFlight && this.pulsing) {
      this.endPulseAfter(Math.max(0, MIN_PULSE_MS - elapsed));
    } else {
      this.pulsing = false;
      this.clearPulse();
    }
    this.deps.onChange();
  }

  /** Leaving the host or pairing again: the failure is forgotten. */
  reset(): void {
    this.failed = false;
    this.deps.onChange();
  }

  private active(): boolean {
    return this.linked && this.deps.onScreen() && !pageHidden();
  }

  private start(): void {
    this.inFlight = true;
    this.sentAt = Date.now();
    this.pulsing = true;
    this.clearPulse();
    this.clearDeadline();
    this.deadline = globalThis.setTimeout(() => this.timeout(), DEADLINE_MS);
    this.deps.onChange();
  }

  private timeout(): void {
    this.deadline = null;
    this.inFlight = false;
    this.failed = true;
    this.pulsing = false;
    this.clearPulse();
    this.scheduleNext();
    this.deps.onChange();
  }

  /** Inactive: nothing is due, a request in flight is dropped (not failed). */
  private stop(): void {
    this.clearNext();
    this.clearDeadline();
    this.clearPulse();
    const changed = this.inFlight || this.pulsing;
    this.inFlight = false;
    this.pulsing = false;
    if (changed) {
      this.deps.onChange();
    }
  }

  private endPulseAfter(ms: number): void {
    this.clearPulse();
    if (ms === 0) {
      this.pulsing = false;
      return;
    }
    this.pulseTimer = globalThis.setTimeout(() => {
      this.pulseTimer = null;
      if (!this.inFlight) {
        this.pulsing = false;
        this.deps.onChange();
      }
    }, ms);
  }

  private scheduleNext(): void {
    this.clearNext();
    this.nextTimer = globalThis.setTimeout(() => {
      this.nextTimer = null;
      this.refresh();
    }, REFRESH_MS);
  }

  private clearNext(): void {
    if (this.nextTimer !== null) {
      globalThis.clearTimeout(this.nextTimer);
      this.nextTimer = null;
    }
  }

  private clearDeadline(): void {
    if (this.deadline !== null) {
      globalThis.clearTimeout(this.deadline);
      this.deadline = null;
    }
  }

  private clearPulse(): void {
    if (this.pulseTimer !== null) {
      globalThis.clearTimeout(this.pulseTimer);
      this.pulseTimer = null;
    }
  }

  private readonly onVisibility = (): void => {
    this.refresh();
  };

  /** Drops the page listener; the app keeps one sync for its lifetime. */
  dispose(): void {
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    this.stop();
  }
}
