// SPDX-License-Identifier: Apache-2.0
// The tactile loading hive: every mode mounts the full-bleed stage with
// the wait's real status as a quiet secondary line (never a headline or a
// spinner), a tap ignites the touched cell and its BFS neighbor rings on
// the 0/60/120 ms wave, hiding the page pauses the stepping, and destroy
// stops everything. Happy-dom has no canvas 2d, so the tests inject small
// synthetic geometry, a stub frame context and stub sprite stores.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ON } from "../../../../packages/look/fondo/canopy.js";
import { createSpriteStore } from "../../../../packages/look/fondo/sprites.js";
import { LOADED_BASE, stepLoaded } from "../src/hive-download.js";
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
  const ctx: HiveFrameCtx = {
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
      const sprite = (image as { sprite?: number }).sprite;
      log.push(`drawImage:${sprite ?? "?"}`);
      if (sprite !== undefined) {
        log.push(`alpha:${ctx.globalAlpha}`);
      }
    },
  };
  return ctx;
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
  geometry: { box: DOMRect; comb: boolean } = { box: STAGE_BOX, comb: false },
): HiveLoadingHandle {
  host.getBoundingClientRect = () => geometry.box;
  const handle = mountHiveLoading(host, {
    initialStatus,
    mode,
    cells: CELLS,
    mapSize: { w: 7, h: 1 },
    locate,
    comb: geometry.comb ? { source: {}, width: 7, height: 1 } : undefined,
    createContext: () => stubCtx(log),
    sprites: stubSprites(),
    pulseSprites: stubSprites(),
  });
  for (const el of host.querySelectorAll(".hive-canvases")) {
    (el as HTMLElement).getBoundingClientRect = () => geometry.box;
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

  it("the first frame already shows lit and fading cells", () => {
    // A fixed random source keeps the primed comb the same on every run.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const log: string[] = [];
    // A 60 px stage puts all seven cells in view; the comb lets the layout find them.
    const box = { ...STAGE_BOX, height: 60, bottom: 60 } as unknown as DOMRect;
    const handle = mountTest(host, log, "connecting", "Attaching…", undefined, {
      box,
      comb: true,
    });
    // Step frame by frame until the first paint lands.
    for (let tick = 0; tick < 200 && !log.some((line) => line.startsWith("alpha:")); tick++) {
      vi.advanceTimersByTime(16);
    }
    const alphas = log
      .filter((line) => line.startsWith("alpha:"))
      .map((line) => Number(line.slice("alpha:".length)));
    // Lit cells paint near full strength (0.55); a cell that just died still paints, fainter.
    expect(alphas.some((a) => a >= 0.5)).toBe(true);
    expect(alphas.some((a) => a > 0.01 && a < 0.5)).toBe(true);
    handle.destroy();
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
    // The scatter is painted once on mount, then the still never animates.
    expect(log.length).toBeGreaterThan(0);
    const scattered = log.length;
    vi.advanceTimersByTime(1000);
    expect(log.length).toBe(scattered);
    tap(host);
    vi.advanceTimersByTime(600);
    const faded = log.length;
    expect(drawnSprites(log)).toContain(0);
    // The single-cell fade finished: nothing else ever draws again.
    vi.advanceTimersByTime(3000);
    expect(log.length).toBe(faded);
    handle.destroy();
  });

  it("with reduced motion repaints the still scatter after every layout", () => {
    const log: string[] = [];
    let resized: (() => void) | null = null;
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        resized = cb;
      }
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    } as unknown as typeof ResizeObserver;
    try {
      host.getBoundingClientRect = () => STAGE_BOX;
      const handle = mountHiveLoading(host, {
        initialStatus: "Attaching…",
        mode: "connecting",
        reduced: true,
        cells: CELLS,
        mapSize: { w: 7, h: 1 },
        // The comb is injected, so the layout places the buffers (the path a real comb takes).
        comb: { source: {}, width: 7, height: 1 },
        locate: () => 0,
        createContext: () => stubCtx(log),
        sprites: stubSprites(),
        pulseSprites: stubSprites(),
      });
      for (const el of host.querySelectorAll(".hive-canvases")) {
        (el as HTMLElement).getBoundingClientRect = () => STAGE_BOX;
      }
      expect(resized).not.toBeNull();
      const before = log.length;
      (resized as unknown as () => void)();
      // A layout pass redraws the lit scatter, so the comb is not left blank.
      expect(drawnSprites(log.slice(before))).not.toHaveLength(0);
      handle.destroy();
    } finally {
      globalThis.ResizeObserver = original;
    }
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

/** Twenty unit cells in a row: a 100 px pane shows the middle ten (indices 5 to 14). */
function rowCells(): Array<CanopyCell | null> {
  return Array.from({ length: 20 }, (_, i) => ({ x: i, y: 0, w: 1, h: 1, n: [] }));
}

function paneBox(width: number): DOMRect {
  return {
    x: 0, y: 0, left: 0, top: 0, right: width, bottom: 10, width, height: 10,
    toJSON: () => ({}),
  } as unknown as DOMRect;
}

/** A download hive over the row, reduced motion, in a pane `width` px wide. */
function mountRow(host: HTMLElement, log: string[], width: number) {
  let box = paneBox(width);
  let onResize: () => void = () => {};
  host.getBoundingClientRect = () => box;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        onResize = cb;
      }
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    },
  );
  const handle = mountHiveLoading(host, {
    initialStatus: "",
    mode: "download",
    reduced: true,
    cells: rowCells(),
    mapSize: { w: 20, h: 1 },
    comb: { source: {}, width: 20, height: 1 },
    locate: () => 0,
    createContext: () => stubCtx(log),
    sprites: createSpriteStore(20, (n) => ({ sprite: n }) as unknown as CanvasImageSource),
    pulseSprites: createSpriteStore(20, (n) => ({ sprite: n }) as unknown as CanvasImageSource),
  });
  return {
    handle,
    resize(next: number): void {
      box = paneBox(next);
      host.getBoundingClientRect = () => box;
      onResize();
    },
  };
}

describe("mountHiveLoading download share across a pane narrower than the comb", () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    vi.unstubAllGlobals();
  });

  it.each([
    [0, 0],
    [0.1, 1],
    [0.25, 2],
    [0.5, 5],
    [0.75, 7],
    [1, 10],
  ])("lights floor(%s of the visible cells), all inside the pane", (fraction, count) => {
    const log: string[] = [];
    const { handle } = mountRow(host, log, 100);
    handle.setFill(fraction);
    const lit = litSprites(log);
    expect(lit.size).toBe(count);
    for (const k of lit) {
      expect(k).toBeGreaterThanOrEqual(5);
      expect(k).toBeLessThanOrEqual(14);
    }
    handle.destroy();
  });

  it("lights the cells nearest the pane's centre first", () => {
    const log: string[] = [];
    const { handle } = mountRow(host, log, 100);
    handle.setFill(0.25);
    // The pane centre is x = 50: cells 9 and 10 (centres 45 and 55) go first.
    expect(litSprites(log)).toEqual(new Set([9, 10]));
    handle.destroy();
  });

  it("keeps the same fraction when the pane changes size mid-download", () => {
    const log: string[] = [];
    const { handle, resize } = mountRow(host, log, 100);
    handle.setFill(0.5);
    expect(litSprites(log).size).toBe(5);
    log.length = 0;
    resize(200);
    // At 200 px all twenty cells are visible: half of them, centre-out.
    expect(litSprites(log)).toEqual(new Set([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]));
    log.length = 0;
    // A smaller share afterwards does not darken the comb.
    handle.setFill(0.2);
    expect(litSprites(log).size).toBe(10);
    handle.destroy();
  });

  it("keeps the share it had when the download failed, through a resize", () => {
    const log: string[] = [];
    const { handle, resize } = mountRow(host, log, 100);
    handle.setFill(0.5);
    handle.stall();
    // A share that arrives after the failure does not move the comb.
    handle.setFill(1);
    log.length = 0;
    resize(200);
    expect(litSprites(log).size).toBe(10);
    handle.destroy();
  });
});

/** A side x side grid of unit cells, each touching its orthogonal neighbours. */
function gridCells(side: number): Array<CanopyCell | null> {
  const cells: Array<CanopyCell | null> = [];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const n: number[] = [];
      if (x > 0) n.push(y * side + x - 1);
      if (x < side - 1) n.push(y * side + x + 1);
      if (y > 0) n.push((y - 1) * side + x);
      if (y < side - 1) n.push((y + 1) * side + x);
      cells.push({ x, y, w: 1, h: 1, n });
    }
  }
  return cells;
}

describe("mountHiveLoading keeps the comb moving", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

/** A line of `n` unit cells, each touching its neighbours. */
function lineCells(n: number): Array<CanopyCell | null> {
  return Array.from({ length: n }, (_, i) => ({
    x: i,
    y: 0,
    w: 1,
    h: 1,
    n: [i - 1, i + 1].filter((j) => j >= 0 && j < n),
  }));
}

/** A live (non-reduced) download hive over the line, in a pane `width` px wide. */
function mountLiveLine(host: HTMLElement, log: string[], width: number): HiveLoadingHandle {
  const box = paneBox(width);
  host.getBoundingClientRect = () => box;
  const handle = mountHiveLoading(host, {
    initialStatus: "",
    mode: "download",
    reduced: false,
    cells: lineCells(20),
    mapSize: { w: 20, h: 1 },
    comb: { source: {}, width: 20, height: 1 },
    locate: () => 0,
    createContext: () => stubCtx(log),
    sprites: createSpriteStore(20, (n) => ({ sprite: n }) as unknown as CanvasImageSource),
    pulseSprites: createSpriteStore(20, (n) => ({ sprite: n }) as unknown as CanvasImageSource),
  });
  for (const el of host.querySelectorAll(".hive-canvases")) {
    (el as HTMLElement).getBoundingClientRect = () => box;
  }
  return handle;
}

/** The strongest painted alpha per sprite in the log window. */
function maxAlpha(log: string[]): Map<number, number> {
  const out = new Map<number, number>();
  for (let i = 0; i + 1 < log.length; i++) {
    const draw = /^drawImage:(\d+)$/.exec(log[i] ?? "");
    const alpha = /^alpha:(.+)$/.exec(log[i + 1] ?? "");
    if (draw && alpha && draw[1] !== undefined && alpha[1] !== undefined) {
      const sprite = Number(draw[1]);
      out.set(sprite, Math.max(out.get(sprite) ?? 0, Number(alpha[1])));
    }
  }
  return out;
}

describe("stepLoaded", () => {
  const cells = lineCells(5);

  it("never lights a cell outside the loaded area", () => {
    const filled = new Uint8Array([1, 1, 1, 1, 0]);
    let state = new Uint8Array([ON, ON, 0, 0, ON]);
    let next = new Uint8Array(5);
    for (let step = 0; step < 20; step++) {
      stepLoaded(state, next, cells, filled, () => 0);
      const tmp = state;
      state = next;
      next = tmp;
      for (let k = 0; k < 5; k++) {
        if (state[k] === ON) {
          expect(filled[k]).toBe(1);
        }
      }
    }
    // The unloaded cell is forced dark even while it claims to be lit.
    expect(state[4]).toBe(0);
  });

  it("counts births only from loaded lit neighbours", () => {
    const state = new Uint8Array([0, ON, 0, ON, 0]);
    const next = new Uint8Array(5);
    // Both neighbours loaded and lit: the middle cell is born.
    stepLoaded(state, next, cells, new Uint8Array([1, 1, 1, 1, 1]), () => 0);
    expect(next[2]).toBe(ON);
    // The same lit neighbour unloaded: no birth.
    stepLoaded(state, next, cells, new Uint8Array([1, 1, 1, 0, 1]), () => 0);
    expect(next[2]).toBe(0);
  });
});

describe("mountHiveLoading download automaton", () => {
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

  // A 100 px pane over the twenty-cell line shows the middle ten
  // (indices 5 to 14); centre-out order starts 9, 10, 8, 11, 7, ...
  // so a half share loads exactly {7, 8, 9, 10, 11}.
  it("runs the automaton only inside the loaded cells", () => {
    const log: string[] = [];
    const handle = mountLiveLine(host, log, 100);
    handle.setFill(0.5);
    for (let t = 0; t < 2000; t += 16) {
      vi.advanceTimersByTime(16);
    }
    const peaks = maxAlpha(log);
    expect(peaks.size).toBeGreaterThan(0);
    for (const sprite of peaks.keys()) {
      expect(sprite).toBeGreaterThanOrEqual(7);
      expect(sprite).toBeLessThanOrEqual(11);
    }
    // The wave really ran: an edge cell flared near full brightness
    // before fading (a flat base alone never gets there).
    expect(Math.max(...peaks.values())).toBeGreaterThanOrEqual(0.4);
    // With no new data the wave dies out: on a line no birth is possible,
    // so every loaded cell settles back near the dim base. A flat fill
    // would still show full brightness here.
    log.length = 0;
    for (let t = 0; t < 1000; t += 16) {
      vi.advanceTimersByTime(16);
    }
    const settled = maxAlpha(log);
    expect(settled.size).toBeGreaterThan(0);
    for (const alpha of settled.values()) {
      expect(alpha).toBeLessThan(0.2);
    }
    handle.destroy();
  });

  it("lights each progress step as a wave at the edge, then dims", () => {
    // No births: the only lit cells are the progress edge itself.
    // (Direct assignment: the file already leaks a random spy above, and
    // stacking another spyOn here would disturb it for later tests.)
    const realRandom = Math.random;
    Math.random = () => 1;
    const log: string[] = [];
    const handle = mountLiveLine(host, log, 100);
    handle.setFill(0.25);
    for (let t = 0; t < 2000; t += 16) {
      vi.advanceTimersByTime(16);
    }
    log.length = 0;
    // A quarter share loads {9, 10}; a half share adds {7, 8, 11}.
    handle.setFill(0.5);
    for (let t = 0; t < 160; t += 16) {
      vi.advanceTimersByTime(16);
    }
    const peaks = maxAlpha(log);
    for (const k of [7, 8, 11]) {
      expect(peaks.get(k) ?? 0).toBeGreaterThan(0.3);
    }
    for (const k of [9, 10]) {
      expect(peaks.get(k) ?? 0).toBeLessThan(0.2);
    }
    // With no new data the fresh edge dims back to the base too. The
    // first windows still carry the rise transient, so they are skipped.
    for (let t = 0; t < 500; t += 16) {
      vi.advanceTimersByTime(16);
    }
    log.length = 0;
    for (let t = 0; t < 3000; t += 16) {
      vi.advanceTimersByTime(16);
    }
    const settled = maxAlpha(log);
    expect(settled.size).toBeGreaterThan(0);
    for (const alpha of settled.values()) {
      expect(alpha).toBeLessThan(0.2);
    }
    Math.random = realRandom;
    handle.destroy();
  });

  it("stalls still and dim: one base paint, then nothing", () => {
    const log: string[] = [];
    const handle = mountLiveLine(host, log, 100);
    handle.setFill(0.5);
    for (let t = 0; t < 500; t += 16) {
      vi.advanceTimersByTime(16);
    }
    log.length = 0;
    handle.stall();
    const peaks = maxAlpha(log);
    expect(new Set(peaks.keys())).toEqual(new Set([7, 8, 9, 10, 11]));
    for (const alpha of peaks.values()) {
      expect(alpha).toBeCloseTo(LOADED_BASE, 1);
    }
    const frozen = log.length;
    for (let t = 0; t < 3000; t += 16) {
      vi.advanceTimersByTime(16);
    }
    expect(log.length).toBe(frozen);
    handle.destroy();
  });

  it("never shrinks the loaded area, and fills everything at 100%", () => {
    const log: string[] = [];
    const { handle } = mountRow(host, log, 100);
    handle.setFill(0.1);
    expect(litSprites(log).size).toBe(1);
    handle.setFill(0.5);
    expect(litSprites(log).size).toBe(5);
    handle.setFill(0.3);
    expect(litSprites(log).size).toBe(5);
    handle.setFill(1);
    expect(litSprites(log)).toEqual(new Set([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]));
    handle.destroy();
  });

  it("with reduced motion paints the share at the base, with no loop", () => {
    const log: string[] = [];
    const { handle } = mountRow(host, log, 100);
    handle.setFill(0.5);
    const peaks = maxAlpha(log);
    expect(new Set(peaks.keys())).toEqual(new Set([7, 8, 9, 10, 11]));
    // No automaton flare: every loaded cell sits at the dim base.
    for (const alpha of peaks.values()) {
      expect(alpha).toBeCloseTo(LOADED_BASE, 1);
    }
    const painted = log.length;
    vi.advanceTimersByTime(2000);
    expect(log.length).toBe(painted);
    handle.destroy();
  });

  it("keeps the loaded base in a single named constant", () => {
    expect(LOADED_BASE).toBe(0.09);
    const here = path.dirname(fileURLToPath(import.meta.url));
    // Neither hive source may carry a bare 0.09: the only definition lives
    // in hive-download.ts, and hive-loading.ts reaches it through helpers.
    for (const name of ["hive-download.ts", "hive-loading.ts"]) {
      const text = readFileSync(path.join(here, "..", "src", name), "utf8");
      const raw = text
        .split("\n")
        .filter((line) => line.includes("0.09") && !line.includes("LOADED_BASE"));
      expect(raw).toEqual([]);
    }
    const defined = readFileSync(path.join(here, "..", "src", "hive-download.ts"), "utf8")
      .split("\n")
      .filter((line) => line.includes("LOADED_BASE = "));
    expect(defined).toHaveLength(1);
  });
});

  it("never goes blank on a wait that runs for half a minute", () => {
    const side = 20;
    const cells = gridCells(side);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const box = { ...STAGE_BOX, width: 200, height: 200, right: 200, bottom: 200 } as unknown as DOMRect;
    host.getBoundingClientRect = () => box;
    const log: string[] = [];
    const sprites = createSpriteStore(cells.length, (n) => ({ sprite: n }) as unknown as CanvasImageSource);
    const handle = mountHiveLoading(host, {
      initialStatus: "Attaching…",
      mode: "connecting",
      cells,
      mapSize: { w: side, h: side },
      comb: { source: {}, width: side, height: side },
      createContext: () => stubCtx(log),
      sprites,
      pulseSprites: stubSprites(),
    });
    for (const el of host.querySelectorAll(".hive-canvases")) {
      (el as HTMLElement).getBoundingClientRect = () => box;
    }
    // Two seconds of warm-up, then thirty more seconds of waiting. A paint
    // that draws a cell sprite is "alive"; the comb must still be alive in
    // the last second, not only at the start.
    vi.advanceTimersByTime(2000);
    let lastAlive = -Infinity;
    for (let t = 0; t < 30000; t += 16) {
      const before = log.length;
      vi.advanceTimersByTime(16);
      const lines = log.slice(before);
      if (lines.some((line) => /^drawImage:\d+$/.test(line))) {
        lastAlive = t;
      }
    }
    expect(lastAlive).toBeGreaterThanOrEqual(29000);
    handle.destroy();
    host.remove();
  });
});
