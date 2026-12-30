// SPDX-License-Identifier: Apache-2.0
// The dictation bar's live mic level: the AudioContext analyser maths, the
// reduced-motion cadence, the single release on stop, and the silent fallback
// when no AudioContext exists or refuses to build.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MicLevel, REDUCED_MOTION_INTERVAL_MS, levelOf } from "../src/mic-level.js";

/** The sample at index i that the next analyser read returns. */
let wave: (i: number) => number = () => 128;

/** An analyser that fills each read from `wave`. */
class FakeAnalyser {
  fftSize = 256;
  getByteTimeDomainData(buf: Uint8Array): void {
    for (let i = 0; i < buf.length; i += 1) {
      buf[i] = wave(i);
    }
  }
}

/** An AudioContext stand-in that records how often its graph is released. */
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  static throwOnBuild = false;
  readonly analyser = new FakeAnalyser();
  closes = 0;
  disconnects = 0;
  constructor() {
    if (FakeAudioContext.throwOnBuild) {
      throw new Error("AudioContext refused");
    }
    FakeAudioContext.last = this;
  }
  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return {
      connect: () => undefined,
      disconnect: () => {
        this.disconnects += 1;
      },
    };
  }
  createAnalyser(): FakeAnalyser {
    return this.analyser;
  }
  close(): Promise<void> {
    this.closes += 1;
    return Promise.resolve();
  }
}

let frames: FrameRequestCallback[] = [];

function lastContext(): FakeAudioContext {
  if (FakeAudioContext.last === null) {
    throw new Error("no AudioContext was built");
  }
  return FakeAudioContext.last;
}

/** Run the frames queued so far, the way the browser runs one animation frame. */
function runFrame(): void {
  for (const cb of frames.splice(0)) {
    cb(0);
  }
}

function stubReducedMotion(reduce: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query === "(prefers-reduced-motion: reduce)",
    media: query,
  }));
}

const stream = {} as MediaStream;

describe("mic level", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    frames = [];
    FakeAudioContext.last = null;
    FakeAudioContext.throwOnBuild = false;
    wave = () => 128;
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reports a level near 1 for loud samples", () => {
    wave = (i) => (i % 2 === 0 ? 0 : 255);
    const levels: number[] = [];
    new MicLevel(stream, (level) => levels.push(level));
    runFrame();
    expect(levels[0]).toBeGreaterThan(0.95);
    expect(levels.at(-1)).toBeGreaterThan(0.95);
  });

  it("reports 0 for samples sitting at 128", () => {
    const levels: number[] = [];
    new MicLevel(stream, (level) => levels.push(level));
    runFrame();
    expect(levels).toEqual([0, 0]);
  });

  it("asks the analyser for a 2048-sample window", () => {
    new MicLevel(stream, () => undefined);
    expect(lastContext().analyser.fftSize).toBe(2048);
  });

  it("maps -55 dBFS to 0 and -15 dBFS to 1", () => {
    expect(levelOf(new Uint8Array(0))).toBe(0);
    expect(levelOf(new Uint8Array(256).fill(128))).toBe(0);
    // Alternating 128 +/- 23 reads about -15 dBFS: the top anchor.
    const top = Array.from({ length: 256 }, (_, i) => (i % 2 === 0 ? 128 + 23 : 128 - 23));
    expect(levelOf(new Uint8Array(top))).toBeCloseTo(1, 5);
  });

  it("maps a level between the anchors to the middle of the bar", () => {
    // Alternating 128 +/- 2 reads about -36 dBFS: halfway through the window.
    const mid = Array.from({ length: 2048 }, (_, i) => (i % 2 === 0 ? 128 + 2 : 128 - 2));
    const level = levelOf(new Uint8Array(mid));
    expect(level).toBeGreaterThan(0.4);
    expect(level).toBeLessThan(0.6);
  });

  it("reads a 1-LSB toggling as a low level instead of snapping to silence", () => {
    const alternating = Array.from({ length: 256 }, (_, i) => (i % 2 === 0 ? 128 : 129));
    const level = levelOf(new Uint8Array(alternating));
    expect(level).toBeGreaterThan(0);
    expect(level).toBeLessThan(0.4);
  });

  it("maps the RMS of the deviation from 128 to 0..1", () => {
    const quarter = Array.from({ length: 256 }, (_, i) => (i % 2 === 0 ? 128 + 32 : 128 - 32));
    expect(levelOf(new Uint8Array(quarter))).toBeCloseTo(1, 5);
    expect(levelOf(new Uint8Array(256).fill(128))).toBe(0);
  });

  it("rises at once on a loud frame and falls softly over silence", () => {
    wave = (i) => (i % 2 === 0 ? 0 : 255);
    const levels: number[] = [];
    new MicLevel(stream, (level) => levels.push(level));
    expect(levels[0]).toBeGreaterThan(0.95);
    wave = () => 128;
    vi.advanceTimersByTime(16);
    runFrame();
    const falling = levels.at(-1) ?? 0;
    expect(falling).toBeGreaterThan(0);
    expect(falling).toBeLessThan(levels[0] ?? 1);
    for (let frame = 0; frame < 40; frame += 1) {
      vi.advanceTimersByTime(16);
      runFrame();
    }
    expect(levels.at(-1)).toBe(0);
  });

  it("reports at most once every 250 ms under reduced motion", () => {
    stubReducedMotion(true);
    const levels: number[] = [];
    new MicLevel(stream, (level) => levels.push(level));
    for (let frame = 0; frame < 60; frame += 1) {
      vi.advanceTimersByTime(16);
      runFrame();
    }
    // 960 ms of frames: the constructor's report plus at most one per 250 ms.
    expect(levels.length).toBeLessThanOrEqual(1 + Math.floor(960 / REDUCED_MOTION_INTERVAL_MS));
    expect(levels.length).toBeGreaterThan(1);
  });

  it("reports every frame when motion is allowed", () => {
    const levels: number[] = [];
    new MicLevel(stream, (level) => levels.push(level));
    for (let frame = 0; frame < 60; frame += 1) {
      vi.advanceTimersByTime(16);
      runFrame();
    }
    expect(levels.length).toBe(61);
  });

  it("closes the context exactly once even when stop is called twice", () => {
    const meter = new MicLevel(stream, () => undefined);
    const ctx = lastContext();
    meter.stop();
    meter.stop();
    expect(ctx.closes).toBe(1);
    expect(ctx.disconnects).toBe(1);
  });

  it("stops reporting after stop", () => {
    const levels: number[] = [];
    const meter = new MicLevel(stream, (level) => levels.push(level));
    meter.stop();
    const before = levels.length;
    runFrame();
    expect(levels.length).toBe(before);
  });

  it("reports nothing and throws nothing when no AudioContext exists", () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", undefined);
    const levels: number[] = [];
    expect(() => {
      const meter = new MicLevel(stream, (level) => levels.push(level));
      runFrame();
      meter.stop();
    }).not.toThrow();
    expect(levels).toEqual([]);
  });

  it("falls back to webkitAudioContext", () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", FakeAudioContext);
    const levels: number[] = [];
    new MicLevel(stream, (level) => levels.push(level));
    expect(levels.length).toBe(1);
  });

  it("reports nothing and throws nothing when the AudioContext throws", () => {
    FakeAudioContext.throwOnBuild = true;
    const levels: number[] = [];
    expect(() => {
      const meter = new MicLevel(stream, (level) => levels.push(level));
      runFrame();
      meter.stop();
    }).not.toThrow();
    expect(levels).toEqual([]);
  });
});
