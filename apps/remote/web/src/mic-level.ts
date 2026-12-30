// SPDX-License-Identifier: Apache-2.0
// The live microphone level shown while dictating: one AudioContext analyser
// on the stream that is already being recorded, read once per animation
// frame. No library and no second getUserMedia call. Without an
// AudioContext the meter stays silent and the dictation works as before.

/** Reduced-motion readers get at most one level report per this many ms. */
export const REDUCED_MOTION_INTERVAL_MS = 250;

/**
 * The decibel window the bar shows: -55 dBFS reads 0 (a quiet room keeps
 * the band still) and -15 dBFS reads 1, clamped on both ends.
 */
const DB_FLOOR = -55;
const DB_RANGE = 40;

type AudioCtor = new () => AudioContext;

function audioContextCtor(): AudioCtor | null {
  const g = globalThis as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  const ctor = g.AudioContext ?? g.webkitAudioContext;
  return typeof ctor === "function" ? ctor : null;
}

function prefersReducedMotion(): boolean {
  try {
    return typeof globalThis.matchMedia === "function"
      && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** RMS of the samples around 128 on a decibel scale; silence reads 0. */
export function levelOf(samples: Uint8Array): number {
  if (samples.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const sample of samples) {
    const deviation = (sample - 128) / 128;
    sum += deviation * deviation;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (!(rms > 0)) {
    return 0;
  }
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - DB_FLOOR) / DB_RANGE));
}

/**
 * Reports the microphone's level to onLevel while the stream plays. The
 * first report is synchronous in the constructor; stop() releases the
 * audio graph and is safe to call twice.
 */
export class MicLevel {
  private readonly onLevel: (level: number) => void;
  private readonly reduced: boolean;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Uint8Array<ArrayBuffer> | null = null;
  private frame: number | null = null;
  private lastReportAt = 0;
  private stopped = false;
  // The level on screen: rises at once, falls over about half a second so
  // the bar answers speech without jumping between syllables.
  private displayed = 0;
  private prevAt = 0;

  constructor(stream: MediaStream, onLevel: (level: number) => void) {
    this.onLevel = onLevel;
    this.reduced = prefersReducedMotion();
    const Ctor = audioContextCtor();
    if (Ctor === null) {
      this.stopped = true;
      return;
    }
    try {
      this.context = new Ctor();
      this.source = this.context.createMediaStreamSource(stream);
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 2048;
      this.samples = new Uint8Array(this.analyser.fftSize);
      this.source.connect(this.analyser);
    } catch {
      this.stop();
      return;
    }
    this.read(Date.now());
    this.schedule();
  }

  /** Cancel the frame loop, disconnect the source and close the context. */
  stop(): void {
    if (this.stopped && this.context === null) {
      return;
    }
    this.stopped = true;
    if (this.frame !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(this.frame);
    }
    this.frame = null;
    try {
      this.source?.disconnect();
    } catch {
      // Already disconnected: nothing left to release.
    }
    this.source = null;
    const context = this.context;
    this.context = null;
    try {
      void Promise.resolve(context?.close()).catch(() => undefined);
    } catch {
      // A context that refuses to close is already unusable.
    }
  }

  private schedule(): void {
    if (this.stopped || typeof globalThis.requestAnimationFrame !== "function") {
      return;
    }
    this.frame = globalThis.requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    this.frame = null;
    if (this.stopped) {
      return;
    }
    const now = Date.now();
    if (!this.reduced || now - this.lastReportAt >= REDUCED_MOTION_INTERVAL_MS) {
      this.read(now);
    }
    this.schedule();
  };

  private read(now: number): void {
    if (this.analyser === null || this.samples === null) {
      return;
    }
    this.analyser.getByteTimeDomainData(this.samples);
    const instant = levelOf(this.samples);
    if (instant >= this.displayed) {
      this.displayed = instant;
    } else {
      const dt = Math.min(100, Math.max(0, now - this.prevAt));
      this.displayed = Math.max(0, this.displayed - dt / 500);
    }
    this.prevAt = now;
    this.lastReportAt = now;
    this.onLevel(this.displayed);
  }
}
