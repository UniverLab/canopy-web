// SPDX-License-Identifier: Apache-2.0
// The tactile loading hive's geometry: the background comb, the lit cells
// and the glow share one transform (the header's), so a cell lights exactly
// over its own outline at any pane size, and a tap at the left edge, the
// centre or the right edge of a tall pane lights around the finger. Also
// covers the dissolve (fade in place, then destroy) in both motion modes.
// Happy-dom has no canvas 2d, so the frame contexts are recording stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpriteStore } from "../../../../packages/look/fondo/sprites.js";
import { mountHiveLoading } from "../src/hive-loading.js";
import type { HiveFrameCtx, HiveLoadingHandle } from "../src/hive-loading.js";
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";

const MAP = { w: 1813, h: 977 };
const COLS = 30;
const ROWS = 16;
const PITCH = 60;
const CELL = 40;
const PANE = { w: 333, h: 341 };

/** A grid of cells on the map, each linked to its four neighbours. */
function gridCells(): Array<CanopyCell | null> {
  const cells: Array<CanopyCell | null> = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const n: number[] = [];
      if (c > 0) n.push(r * COLS + c - 1);
      if (c < COLS - 1) n.push(r * COLS + c + 1);
      if (r > 0) n.push((r - 1) * COLS + c);
      if (r < ROWS - 1) n.push((r + 1) * COLS + c);
      cells.push({ x: c * PITCH, y: r * PITCH, w: CELL, h: CELL, n });
    }
  }
  return cells;
}

interface DrawCall {
  canvas: HTMLCanvasElement;
  sprite: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/** A frame context that records every sprite it is asked to draw. */
function recordingCtx(canvas: HTMLCanvasElement, calls: DrawCall[]): HiveFrameCtx {
  return {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "",
    setTransform: () => {},
    clearRect: () => {},
    fillRect: () => {},
    drawImage: (image, dx, dy, dw, dh) => {
      const sprite = (image as { sprite?: number }).sprite;
      if (sprite !== undefined) {
        calls.push({ canvas, sprite, dx, dy, dw, dh });
      }
    },
  };
}

/** Layout the hive uses: the comb's scale and offset inside the pane. */
function layoutOf(): { s: number; ox: number; oy: number } {
  const s = Math.max(PANE.w / MAP.w, PANE.h / MAP.h);
  return { s, ox: (PANE.w - MAP.w * s) / 2, oy: (PANE.h - MAP.h * s) / 2 };
}

/** The cell whose background outline holds a pane point, or -1. */
function cellAt(x: number, y: number): number {
  const { s, ox, oy } = layoutOf();
  const mx = (x - ox) / s;
  const my = (y - oy) / s;
  const c = Math.floor(mx / PITCH);
  const r = Math.floor(my / PITCH);
  if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return -1;
  if (mx - c * PITCH > CELL || my - r * PITCH > CELL) return -1;
  return r * COLS + c;
}

function mountGeometry(
  host: HTMLElement,
  calls: DrawCall[],
  extra: { reduced?: boolean } = {},
): HiveLoadingHandle {
  host.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: PANE.w, bottom: PANE.h, width: PANE.w, height: PANE.h }) as DOMRect;
  const cells = gridCells();
  const sprites = createSpriteStore(
    cells.length,
    (n) => ({ sprite: n }) as unknown as CanvasImageSource,
  );
  const handle = mountHiveLoading(host, {
    initialStatus: "Attaching…",
    mode: "connecting",
    reduced: extra.reduced ?? false,
    cells,
    mapSize: MAP,
    comb: { source: {}, width: MAP.w, height: MAP.h },
    locate: cellAt,
    createContext: (canvas) => recordingCtx(canvas, calls),
    sprites,
    pulseSprites: sprites,
  });
  return handle;
}

function canvasesOf(host: HTMLElement): HTMLCanvasElement[] {
  return Array.from(host.querySelectorAll<HTMLCanvasElement>(".hive-canvases canvas"));
}

describe("hive geometry", () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    host.remove();
    for (const el of Array.from(document.querySelectorAll(".hive-loading"))) {
      el.remove();
    }
  });

  it("sizes lit and glow over the comb's own box, not the pane", () => {
    const handle = mountGeometry(host, []);
    const { s, ox, oy } = layoutOf();
    const [, lit, glow] = canvasesOf(host);
    for (const el of [lit, glow]) {
      expect(el).toBeDefined();
      expect(parseFloat(el?.style.left ?? "NaN")).toBeCloseTo(ox, 5);
      expect(parseFloat(el?.style.top ?? "NaN")).toBeCloseTo(oy, 5);
      expect(parseFloat(el?.style.width ?? "NaN")).toBeCloseTo(MAP.w * s, 5);
      expect(parseFloat(el?.style.height ?? "NaN")).toBeCloseTo(MAP.h * s, 5);
    }
    handle.destroy();
  });

  it.each([
    ["left edge", 0],
    ["centre", 15],
    ["right edge", COLS - 1],
  ])("a tap at the %s lights the cell under the finger", (_label, col) => {
    const calls: DrawCall[] = [];
    const handle = mountGeometry(host, calls);
    const { s, ox, oy } = layoutOf();
    const row = Math.floor(ROWS / 2);
    const k = row * COLS + col;
    const cell = gridCells()[k];
    if (!cell) throw new Error("grid has no cell");
    // The finger lands at the middle of that cell's outline on the pane.
    const tapX = ox + (cell.x + CELL / 2) * s;
    const tapY = oy + (cell.y + CELL / 2) * s;
    const [bgCanvas, lit] = canvasesOf(host);
    expect(bgCanvas).toBeDefined();
    const canvas = host.querySelector("canvas");
    canvas?.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: tapX, clientY: tapY, bubbles: true }),
    );
    // The first paint lands after the 33 ms draw cap has elapsed.
    vi.advanceTimersByTime(100);

    const litDraws = calls.filter((c) => c.canvas === lit && c.sprite === k);
    expect(litDraws.length).toBeGreaterThan(0);
    const bufW = lit?.width ?? 1;
    const bufH = lit?.height ?? 1;
    const cssW = parseFloat(lit?.style.width ?? "0");
    const cssH = parseFloat(lit?.style.height ?? "0");
    const left = parseFloat(lit?.style.left ?? "0");
    const top = parseFloat(lit?.style.top ?? "0");
    const scaleX = cssW / bufW;
    const scaleY = cssH / bufH;
    // Stretch is uniform: the cell keeps its proportions at this pane size.
    expect(Math.abs(scaleX - scaleY) / scaleX).toBeLessThan(0.01);
    const draw = litDraws[0];
    if (!draw) throw new Error("no lit sprite for the tapped cell");
    const screenX = left + draw.dx * scaleX;
    const screenY = top + draw.dy * scaleY;
    const screenW = draw.dw * scaleX;
    const screenH = draw.dh * scaleY;
    // It lands on the cell's own background outline...
    expect(Math.abs(screenX - (ox + cell.x * s))).toBeLessThan(2);
    expect(Math.abs(screenY - (oy + cell.y * s))).toBeLessThan(2);
    expect(Math.abs(screenW - CELL * s)).toBeLessThan(2);
    expect(Math.abs(screenH - CELL * s)).toBeLessThan(2);
    // ...and therefore under the finger.
    expect(tapX).toBeGreaterThanOrEqual(screenX);
    expect(tapX).toBeLessThanOrEqual(screenX + screenW);
    expect(tapY).toBeGreaterThanOrEqual(screenY);
    expect(tapY).toBeLessThanOrEqual(screenY + screenH);
    handle.destroy();
  });

  it("dissolves in place: the pointer passes through, then the hive is removed", () => {
    const handle = mountGeometry(host, []);
    handle.dissolve();
    const stage = document.querySelector<HTMLElement>(".hive-loading");
    expect(stage).not.toBeNull();
    expect(stage?.style.pointerEvents).toBe("none");
    expect(stage?.style.opacity).toBe("0");
    vi.advanceTimersByTime(340);
    expect(document.querySelector(".hive-loading")).not.toBeNull();
    vi.advanceTimersByTime(40);
    expect(document.querySelector(".hive-loading")).toBeNull();
  });

  it("the dissolve survives the pane being cleared in the same tick", () => {
    const handle = mountGeometry(host, []);
    handle.dissolve();
    host.replaceChildren();
    const stage = document.querySelector<HTMLElement>(".hive-loading");
    expect(stage).not.toBeNull();
    expect(stage?.style.opacity).toBe("0");
    expect(stage?.style.pointerEvents).toBe("none");
    vi.advanceTimersByTime(360);
    expect(document.querySelector(".hive-loading")).toBeNull();
  });

  it("the reveal grows from the last touch, and reduced motion skips it", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    // A tap at (100, 50) records the last touch for the next mount.
    const first = mountGeometry(host, []);
    host
      .querySelector("canvas")
      ?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 100, clientY: 50, bubbles: true }));
    first.destroy();

    frames.length = 0;
    const handle = mountGeometry(host, []);
    const canvases = host.querySelector<HTMLElement>(".hive-canvases");
    // The reveal is the first frame requested at mount, before the loop.
    expect(frames.length).toBeGreaterThan(0);
    frames[0]?.(performance.now());
    expect(canvases?.style.clipPath).toContain("at 100.0px 50.0px");
    expect(canvases?.style.clipPath).toContain("circle(0.0px");
    // Run every pending frame well past the reveal's end: the clip clears.
    for (const cb of frames.splice(0)) {
      cb(performance.now() + 1000);
    }
    expect(canvases?.style.clipPath).toBe("");
    handle.destroy();

    frames.length = 0;
    const still = mountGeometry(host, [], { reduced: true });
    expect(frames.length).toBe(0);
    expect(host.querySelector<HTMLElement>(".hive-canvases")?.style.clipPath).toBe("");
    still.destroy();
  });

  it("with reduced motion the dissolve is a shorter plain fade", () => {
    const handle = mountGeometry(host, [], { reduced: true });
    handle.dissolve();
    expect(document.querySelector<HTMLElement>(".hive-loading")?.style.transition).toContain("180ms");
    vi.advanceTimersByTime(200);
    expect(document.querySelector(".hive-loading")).toBeNull();
  });
});
