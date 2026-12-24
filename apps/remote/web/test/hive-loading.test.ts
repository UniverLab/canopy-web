// SPDX-License-Identifier: Apache-2.0
// The tactile loading hive: every mode mounts the full-bleed stage with
// the wait's real status as a quiet secondary line (never a headline or a
// spinner), a tap ignites the touched cell and its BFS neighbor rings on
// the 0/60/120 ms wave, hiding the page pauses the stepping, and destroy
// stops everything. Happy-dom has no canvas 2d, so the tests inject small
// synthetic geometry, a stub frame context and stub sprite stores.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpriteStore } from "../../../../packages/look/fondo/sprites.js";
import type { SpriteStore } from "../../../../packages/look/fondo/sprites.js";
import { mountHiveLoading } from "../src/hive-loading.js";
import type { HiveFrameCtx, HiveLoadingHandle, HiveLoadingMode } from "../src/hive-loading.js";
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";

/** A star: center 0, ring 1 is 1/2/3, ring 2 is 4/5/6. */
const CELLS: Array<CanopyCell | null> = [
  { x: 0, y: 0, w: 1, h: 1, n: [1, 2, 3] },
  { x: 1, y: 0, w: 1, h: 1, n: [0, 4] },
  { x: 2, y: 0, w: 1, h: 1, n: [0, 5] },
  { x: 3, y: 0, w: 1, h: 1, n: [0, 6] },
  { x: 4, y: 0, w: 1, h: 1, n: [1] },
  { x: 5, y: 0, w: 1, h: 1, n: [2] },
  { x: 6, y: 0, w: 1, h: 1, n: [3] },
];

function stubSprites(): SpriteStore {
  return createSpriteStore(
    CELLS.length,
    (n) => ({ sprite: n }) as unknown as CanvasImageSource,
  );
}

function stubCtx(log: string[]): HiveFrameCtx {
  return {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "",
    setTransform: () => {
      log.push("setTransform");
    },
    clearRect: () => {
      log.push("clearRect");
    },
    fillRect: () => {
      log.push("fillRect");
    },
    drawImage: (image) => {
      log.push(`drawImage:${(image as { sprite?: number }).sprite ?? "?"}`);
    },
  };
}

const STAGE_BOX = {
  x: 0,
  y: 0,
  left: 0,
  top: 0,
  right: 390,
  bottom: 400,
  width: 390,
  height: 400,
  toJSON: () => ({}),
} as unknown as DOMRect;

function mountTest(
  host: HTMLElement,
  log: string[],
  mode: HiveLoadingMode = "connecting",
  initialStatus = "Attaching…",
  locate: (x: number, y: number) => number = () => 0,
): HiveLoadingHandle {
  host.getBoundingClientRect = () => STAGE_BOX;
  const handle = mountHiveLoading(host, {
    initialStatus,
    mode,
    cells: CELLS,
    mapSize: { w: 7, h: 1 },
    locate,
    createContext: () => stubCtx(log),
    sprites: stubSprites(),
    pulseSprites: stubSprites(),
  });
  for (const el of host.querySelectorAll(".hive-canvases")) {
    (el as HTMLElement).getBoundingClientRect = () => STAGE_BOX;
  }
  return handle;
}

/** Tap the hive's first canvas, like a finger would. */
function tap(host: HTMLElement, x = 195, y = 200): void {
  const canvas = host.querySelector("canvas");
  if (!canvas) {
    throw new Error("no hive canvas to tap");
  }
  canvas.dispatchEvent(
    new MouseEvent("pointerdown", { clientX: x, clientY: y, bubbles: true }),
  );
}

function drawnSprites(log: string[]): number[] {
  return log
    .filter((line) => line.startsWith("drawImage:"))
    .map((line) => Number(line.split(":")[1]));
}

describe("mountHiveLoading", () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  });

  const modes: Array<[HiveLoadingMode, string]> = [
    ["connecting", "Attaching…"],
    ["retrying", "retrying (2)"],
    ["graphs", "Loading graphs"],
    ["offline", "Offline — showing saved shelf"],
  ];
  it.each(modes)(
    "mounts the %s hive with the wait as quiet secondary text",
    (mode, initialStatus) => {
      const log: string[] = [];
      const handle = mountTest(host, log, mode, initialStatus);
      const stage = host.querySelector(".hive-loading");
      expect(stage).not.toBeNull();
      expect(stage?.getAttribute("data-mode")).toBe(mode);
      // Never a headline or a spinner: one quiet line, and only one.
      expect(host.querySelector("h1")).toBeNull();
      expect(host.textContent).not.toMatch(/spinner/i);
      const status = host.querySelector(".hive-status");
      expect(status?.getAttribute("role")).toBe("status");
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.textContent).toBe(initialStatus);
      handle.destroy();
    },
  );

  it("keeps the status truthful through setStatus", () => {
    const log: string[] = [];
    const handle = mountTest(host, log, "connecting", "Attaching…");
    handle.setStatus("retrying (3)");
    expect(host.querySelector(".hive-status")?.textContent).toBe("retrying (3)");
    handle.destroy();
  });

  it("ignites the touched cell and its neighbor rings on the 0/60/120 wave", () => {
    const log: string[] = [];
    const handle = mountTest(host, log);
    tap(host);
    // Ring 0 fires at once; the wave reaches rings 1 and 2 at +60/+120 ms
    // (the 33 ms draw cap means the first paint lands just after a frame).
    vi.advanceTimersByTime(60);
    expect(drawnSprites(log)).toContain(0);
    vi.advanceTimersByTime(70);
    const mid = drawnSprites(log);
    expect(mid).toContain(1);
    expect(mid).toContain(2);
    expect(mid).toContain(3);
    vi.advanceTimersByTime(60);
    const late = drawnSprites(log);
    expect(late).toContain(4);
    expect(late).toContain(5);
    expect(late).toContain(6);
    handle.destroy();
  });

  it("ignores taps that land on no cell", () => {
    const log: string[] = [];
    const handle = mountTest(host, log, "connecting", "Attaching…", () => -1);
    tap(host);
    vi.advanceTimersByTime(500);
    expect(drawnSprites(log)).toHaveLength(0);
    handle.destroy();
  });

  it("pauses stepping while hidden and resumes when visible", () => {
    const log: string[] = [];
    const handle = mountTest(host, log);
    tap(host);
    vi.advanceTimersByTime(200);
    const running = log.length;
    expect(running).toBeGreaterThan(0);
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1000);
    // The loop and the pending ripple timers both stopped mid-hide.
    expect(log.length).toBe(running);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    tap(host);
    vi.advanceTimersByTime(200);
    expect(log.length).toBeGreaterThan(running);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    handle.destroy();
  });

  it("destroy stops timers, frames and handlers with no leaks", () => {
    const log: string[] = [];
    const handle = mountTest(host, log);
    const canvas = host.querySelector("canvas");
    expect(canvas).not.toBeNull();
    tap(host);
    vi.advanceTimersByTime(200);
    expect(log.length).toBeGreaterThan(0);
    handle.destroy();
    expect(host.querySelector(".hive-loading")).toBeNull();
    const frozen = log.length;
    // A tap on the detached canvas and a long wait change nothing.
    canvas?.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true }),
    );
    vi.advanceTimersByTime(2000);
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(log.length).toBe(frozen);
  });

  it("renders the reduced-motion still and fades one cell on tap", () => {
    const log: string[] = [];
    host.getBoundingClientRect = () => STAGE_BOX;
    const handle = mountHiveLoading(host, {
      initialStatus: "Attaching…",
      mode: "connecting",
      reduced: true,
      cells: CELLS,
      mapSize: { w: 7, h: 1 },
      locate: () => 0,
      createContext: () => stubCtx(log),
      sprites: stubSprites(),
      pulseSprites: stubSprites(),
    });
    for (const el of host.querySelectorAll(".hive-canvases")) {
      (el as HTMLElement).getBoundingClientRect = () => STAGE_BOX;
    }
    // No continuous stepping: mounting the still draws nothing.
    vi.advanceTimersByTime(1000);
    expect(log).toHaveLength(0);
    tap(host);
    vi.advanceTimersByTime(600);
    const faded = log.length;
    expect(drawnSprites(log)).toContain(0);
    // The single-cell fade finished: nothing else ever draws again.
    vi.advanceTimersByTime(3000);
    expect(log.length).toBe(faded);
    handle.destroy();
  });

  it("mounts the container and status with no canvas, and never throws on taps", () => {
    const handle = mountHiveLoading(host, { initialStatus: "Attaching…", mode: "connecting" });
    expect(host.querySelector(".hive-loading")).not.toBeNull();
    expect(host.querySelector(".hive-status")?.textContent).toBe("Attaching…");
    expect(() =>
      host.querySelector(".hive-loading")?.dispatchEvent(
        new MouseEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true }),
      ),
    ).not.toThrow();
    handle.setStatus("retrying (1)");
    expect(host.querySelector(".hive-status")?.textContent).toBe("retrying (1)");
    handle.destroy();
    expect(host.querySelector(".hive-loading")).toBeNull();
  });
});

/** The sprite indices drawn, without the canvases the blur and glow draw. */
function litSprites(log: string[]): Set<number> {
  return new Set(drawnSprites(log).filter((n) => !Number.isNaN(n)));
}

describe("mountHiveLoading download mode", () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    host.remove();
  });

  it("lights the centre cells first and keeps them lit as the share grows", () => {
    const log: string[] = [];
    const handle = mountTest(host, log, "download", "");
    handle.setFill(0.3);
    vi.advanceTimersByTime(1000);
    // 0.3 of 7 cells is 2: the centre pair, and nothing else is lit.
    expect(litSprites(log)).toEqual(new Set([2, 3]));
    handle.setFill(0.6);
    vi.advanceTimersByTime(1000);
    // A smaller share afterwards never darkens what is already lit.
    handle.setFill(0.1);
    log.length = 0;
    vi.advanceTimersByTime(1000);
    expect(litSprites(log)).toEqual(new Set([1, 2, 3, 4]));
    handle.destroy();
  });

  it("stalls: the comb stops, the stage says so, and taps do nothing", () => {
    const log: string[] = [];
    const handle = mountTest(host, log, "download", "");
    handle.setFill(0.5);
    handle.stall();
    expect(host.querySelector<HTMLElement>(".hive-loading")?.dataset["state"]).toBe("stalled");
    const frozen = log.length;
    tap(host);
    vi.advanceTimersByTime(3000);
    expect(log.length).toBe(frozen);
    handle.destroy();
  });

  it("with reduced motion paints the share once, with no loop and no ripples", () => {
    const log: string[] = [];
    host.getBoundingClientRect = () => STAGE_BOX;
    const handle = mountHiveLoading(host, {
      initialStatus: "",
      mode: "download",
      reduced: true,
      cells: CELLS,
      mapSize: { w: 7, h: 1 },
      locate: () => 0,
      createContext: () => stubCtx(log),
      sprites: stubSprites(),
      pulseSprites: stubSprites(),
    });
    handle.setFill(0.5);
    const painted = log.length;
    expect(painted).toBeGreaterThan(0);
    vi.advanceTimersByTime(2000);
    tap(host);
    vi.advanceTimersByTime(2000);
    expect(log.length).toBe(painted);
    handle.destroy();
  });
});
