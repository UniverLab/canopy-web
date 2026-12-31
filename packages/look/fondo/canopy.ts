// Copied from univerlab src/scripts/fondos/canopy.ts (import extensions and observer typing adapted)
import { hostCanvas, pointerIn, loop, decodeImage } from './runtime.js';
import type { Fondo, FondoOpts, MountFondo, ObservedCanvas, FondoImage } from './runtime.js';
import { loadCellIndex, lookupCell } from './cell-map.js';
import type { CellIndex, LabelRows } from './cell-map.js';
import { createSpriteStore, drawCells, writeCellPixels } from './sprites.js';
import type { SpriteStore } from './sprites.js';

const TEAL = '#3fb8b0';
// A macrotask boundary: the map blit, the sliced decode and the layout
// tail each settle in their own task, so no single task holds all three.
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
export const STEP_MS = 120;
export const ON = 1;
export const DYING = 2;
// Shared frame budget, reused by the loading hive so phones stay cool:
// cells step every 120ms, so 30fps is already smooth (DRAW_MS), and the
// glow pass runs at 1/BLUR_DOWN resolution before the smoothed upscale.
export const DRAW_MS = 33;
export const BLUR_DOWN = 4;
const BIRTH = 0.8;
const HALO = 0.5;
export const COMB_ALPHA = 0.035;
const REVIVE_IDLE = 4000;
const REVIVE_GAP = 3000;
// The header mount's own mask stays as it was: a hole in the middle for
// the header content to read through.
export const MASK = 'radial-gradient(ellipse 66% 76% at 50% 44%, transparent 0 38%, #000 88%)';

export interface CanopyCell {
  x: number;
  y: number;
  w: number;
  h: number;
  n: number[];
}

export function stepCells(
  state: Uint8Array,
  next: Uint8Array,
  cells: Array<{ n: number[] } | null>,
  rand: () => number = Math.random
): Uint8Array {
  for (let k = 0; k < state.length; k++) {
    const cell = cells[k];
    if (!cell) {
      next[k] = 0;
      continue;
    }
    if (state[k] === ON) {
      next[k] = DYING;
    } else if (state[k] === DYING) {
      next[k] = 0;
    } else {
      let on = 0;
      for (const j of cell.n) {
        if (state[j] === ON) on++;
      }
      next[k] = on === 2 && rand() < BIRTH ? ON : 0;
    }
  }
  return next;
}

/**
 * The touch ripple's rings: a breadth-first walk over `cell.n` out from
 * `start`, one entry per ring (ring 0 is just `[start]`). Holes (`null`)
 * are never entered and never reported; `depth` counts the rings past the
 * center (2 means three rings: 0, 1, 2). Pure: the loading hive schedules
 * one ring per timer tick and ignites each with `igniteRings`.
 */
export function rippleRings(
  cells: Array<{ n: number[] } | null>,
  start: number,
  depth = 2,
): number[][] {
  if (start < 0 || start >= cells.length || cells[start] === null) {
    return [];
  }
  const seen = new Set<number>([start]);
  const rings: number[][] = [[start]];
  let frontier: number[] = [start];
  for (let ring = 0; ring < depth; ring++) {
    const nextRing: number[] = [];
    for (const k of frontier) {
      const cell = cells[k];
      if (!cell) {
        continue;
      }
      for (const j of cell.n) {
        if (j < 0 || j >= cells.length || seen.has(j) || cells[j] === null) {
          continue;
        }
        seen.add(j);
        nextRing.push(j);
      }
    }
    if (nextRing.length === 0) {
      break;
    }
    rings.push(nextRing);
    frontier = nextRing;
  }
  return rings;
}

/** Light every cell of `rings` at once: the ripple's timers ignite one ring per tick. */
export function igniteRings(state: Uint8Array, rings: number[][]): void {
  for (const ring of rings) {
    for (const k of ring) {
      if (k >= 0 && k < state.length) {
        state[k] = ON;
      }
    }
  }
}

export const mount: MountFondo = (host: HTMLElement, opts: FondoOpts): Fondo => {
  const { base, reduced } = opts;

  const { canvas, ctx: c, size } = hostCanvas(host);
  canvas.style.setProperty('mask-image', MASK);
  canvas.style.setProperty('-webkit-mask-image', MASK);

  if (reduced) {
    let still: FondoImage | null = null;
    // A resize clears the canvas (hostCanvas reassigns its size), so the still is repainted on every resize.
    const paintStill = () => {
      if (!still) return;
      const sz = size();
      const mapW = still.width || 1;
      const mapH = still.height || 1;
      const s = Math.max(sz.w / mapW, sz.h / mapH);
      const ox = (sz.w - mapW * s) / 2;
      const oy = (sz.h - mapH * s) / 2;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
      c.setTransform(sz.dpr * s, 0, 0, sz.dpr * s, sz.dpr * ox, sz.dpr * oy);
      c.globalAlpha = COMB_ALPHA;
      c.drawImage(still.source, 0, 0);
      c.globalAlpha = 1;
    };
    decodeImage(base + 'panal.webp').then((img) => {
      still = img;
      paintStill();
    });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(paintStill) : null;
    ro?.observe(host);
    return {
      setNight() {},
      destroy() {
        ro?.disconnect();
        (canvas as ObservedCanvas).__ro?.disconnect?.();
        canvas.remove();
      },
    };
  }

  // Cost model (measured on a 4x-throttled phone): the comb never moves, so
  // `canvas` holds it alone and is repainted only on a resize. The lit cells
  // and their glow are small canvases the compositor scales and blends
  // (plus-lighter) — a full-screen drawImage with 'lighter' was 15ms a frame.
  const layer = document.createElement('div');
  layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
  layer.style.setProperty('mask-image', MASK);
  layer.style.setProperty('-webkit-mask-image', MASK);
  const lit = document.createElement('canvas');
  const lc = lit.getContext('2d') as CanvasRenderingContext2D;
  const glow = document.createElement('canvas');
  const gc = glow.getContext('2d') as CanvasRenderingContext2D;
  for (const el of [lit, glow]) {
    el.style.position = 'absolute';
    layer.appendChild(el);
  }
  glow.style.opacity = '0.9';
  glow.style.mixBlendMode = 'screen';
  glow.style.mixBlendMode = 'plus-lighter';
  host.appendChild(layer);
  const tiny = document.createElement('canvas');
  const tc = tiny.getContext('2d') as CanvasRenderingContext2D;
  // The comb pre-scaled to the glow's size, so the per-frame mask is a 1:1 copy.
  const combGlow = document.createElement('canvas');
  const cg = combGlow.getContext('2d') as CanvasRenderingContext2D;

  let dpr = 1;
  let w = 0;
  let h = 0;
  let s = 1;
  let ox = 0;
  let oy = 0;
  let map: { w: number; h: number; cells: CanopyCell[] } | null = null;
  let comb: FondoImage | null = null;
  let cells: CanopyCell[] = [];
  // Empty and sparse up front: a cell's sprite is built the first time a
  // frame draws it, then cached and reused. At most a handful of cells
  // are lit at once, so the per-frame cost stays bounded.
  let store: SpriteStore | null = null;
  let index: CellIndex | null = null;
  let state: Uint8Array | null = null;
  let next: Uint8Array | null = null;
  let vis: Float32Array | null = null;
  // The live set: indices whose visibility is still settling or whose
  // state is lit. Every frame touches only these (dozens at most) instead
  // of all 3696 cells, and the canvases repaint only while the set is
  // non-empty — between ignitions the loop idles with no raster work.
  const active: number[] = [];
  let activeFlag: Uint8Array | null = null;
  const markActive = (k: number): void => {
    if (
      k < 0 ||
      activeFlag === null ||
      state === null ||
      k >= activeFlag.length ||
      activeFlag[k] ||
      !cells[k]
    ) {
      return;
    }
    activeFlag[k] = 1;
    active.push(k);
  };
  // The lit/glow backing scale: the fixed HALO oversizes small screens
  // (a 390px phone painted 906px-wide canvases), so the mount clamps the
  // backing to the displayed size times dpr, never above HALO. Desktop
  // headers keep HALO; phones raster ~2.4x fewer pixels per repaint.
  let haloScale = HALO;

  let lastStep = 0;
  let lastInput = 0;
  let lastRevive = 0;
  let lastCell = -1;
  let lastDraw = 0;
  let blank = false;
  let ready = false;

  const layout = () => {
    const sz = size();
    dpr = sz.dpr;
    w = sz.w;
    h = sz.h;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    if (!map || !comb) return;
    s = Math.max(w / map.w, h / map.h);
    ox = (w - map.w * s) / 2;
    oy = (h - map.h * s) / 2;
    for (const el of [lit, glow]) {
      el.style.left = ox + 'px';
      el.style.top = oy + 'px';
      el.style.width = map.w * s + 'px';
      el.style.height = map.h * s + 'px';
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    c.globalAlpha = COMB_ALPHA;
    c.drawImage(comb.source, 0, 0);
    c.globalAlpha = 1;
  };

  const hex = TEAL.match(/\w\w/g) as string[];
  const [r, g, b] = hex.map((x) => parseInt(x, 16));

  const buildSprite = (n: number): HTMLCanvasElement | null => {
    const cell = cells[n];
    if (!cell || !map || !index) return null;
    const sp = document.createElement('canvas');
    sp.width = cell.w;
    sp.height = cell.h;
    const sc = sp.getContext('2d') as CanvasRenderingContext2D;
    const img = sc.createImageData(cell.w, cell.h);
    writeCellPixels(img.data, cell, map.w, index.ids, n + 1, r, g, b);
    sc.putImageData(img, 0, 0);
    return sp;
  };

  const cellAt = (x: number, y: number): number => {
    if (!map) return -1;
    const ix = Math.floor((x - ox) / s);
    const iy = Math.floor((y - oy) / s);
    // -1 until the last id slice lands; pointer input before that is ignored.
    return lookupCell(index, ix, iy);
  };

  const seed = (k: number) => {
    if (k < 0 || !cells[k] || !state) return;
    state[k] = ON;
    markActive(k);
    const ns = cells[k].n;
    if (ns && ns.length) {
      const j = ns[(Math.random() * ns.length) | 0];
      state[j] = ON;
      markActive(j);
    }
  };

  const input = (x: number, y: number) => {
    lastInput = performance.now();
    const k = cellAt(x, y);
    if (k !== lastCell) {
      seed(k);
      lastCell = k;
    }
  };

  const frame = (now: number) => {
    if (!ready || !map || !comb || !state || !next || !vis || !store) return;
    const sz = size();
    if (sz.w !== w || sz.h !== h || sz.dpr !== dpr || w === 0) layout();
    if (now - lastStep > STEP_MS) {
      stepCells(state, next, cells, Math.random);
      const tmp = state;
      state = next;
      next = tmp;
      lastStep = now;
      let alive = 0;
      for (let k = 0; k < state.length; k++) {
        if (state[k] === ON) alive++;
        // Births land on cells no seed ever touched: admit them here, in
        // the same scan that counts the living, so no extra pass is needed.
        if (state[k] !== 0) markActive(k);
      }
      if (
        alive < 2 &&
        now - lastInput > REVIVE_IDLE &&
        now - lastRevive > REVIVE_GAP
      ) {
        seed((Math.random() * cells.length) | 0);
        lastRevive = now;
      }
    }

    if (now - lastDraw < DRAW_MS) return;
    // Fades are rated per 60fps frame; scale them to the real gap.
    const steps = lastDraw ? Math.min((now - lastDraw) / 16.7, 6) : 1;
    lastDraw = now;

    // Only the live set fades here: every other cell is settled dark with
    // a cached (or never built) sprite, so skipping it changes nothing.
    // Fades snap to their target inside half a percent, which empties the
    // set and idles the loop — without the snap the geometric tail would
    // repaint forever.
    let litAny = false;
    for (let i = active.length - 1; i >= 0; i--) {
      const k = active[i];
      if (!cells[k]) {
        active[i] = active[active.length - 1];
        active.pop();
        if (activeFlag) activeFlag[k] = 0;
        continue;
      }
      const target = state[k] === ON ? 0.55 : state[k] === DYING ? 0.18 : 0;
      const rate = target > vis[k] ? 0.5 : 0.08;
      let v = vis[k] + (target - vis[k]) * (1 - Math.pow(1 - rate, steps));
      if (Math.abs(target - v) < 0.005) v = target;
      vis[k] = v;
      if (v >= 0.01) {
        litAny = true;
      } else if (state[k] === 0) {
        active[i] = active[active.length - 1];
        active.pop();
        if (activeFlag) activeFlag[k] = 0;
      }
    }
    // Nothing glows: clear once and leave both canvases alone until a cell lights.
    if (!litAny && blank) return;
    blank = !litAny;

    lc.globalCompositeOperation = 'source-over';
    lc.clearRect(0, 0, lit.width, lit.height);
    drawCells(lc, store, cells, vis, haloScale, active);

    tc.globalCompositeOperation = 'copy';
    tc.drawImage(lit, 0, 0, tiny.width, tiny.height);
    gc.globalCompositeOperation = 'copy';
    gc.drawImage(tiny, 0, 0, glow.width, glow.height);
    gc.globalCompositeOperation = 'source-in';
    gc.drawImage(combGlow, 0, 0);
  };

  const unsubPointer = pointerIn(
    host,
    (x, y) => input(x, y),
    () => {
      lastCell = -1;
    }
  );

  const stopLoop = loop(host, frame);

  Promise.all([
    fetch(base + 'celdas.json').then((r) => r.json()),
    decodeImage(base + 'celdas.png'),
    decodeImage(base + 'panal.webp'),
  ]).then(async ([m, labels, img]) => {
    // The fetch resolution settles on its own: no canvas work piles onto it.
    await nextTask();
    map = m;
    cells = m.cells;
    comb = img;
    state = new Uint8Array(cells.length);
    next = new Uint8Array(cells.length);
    vis = new Float32Array(cells.length);
    store = createSpriteStore(cells.length, buildSprite);
    const k = document.createElement('canvas');
    k.width = map!.w;
    k.height = map!.h;
    const kc = k.getContext('2d') as CanvasRenderingContext2D;
    // The full-map blit arrives in strips, one per task: a single
    // 1813x977 drawImage stalled a 4x-throttled phone past the longtask
    // budget, so each strip settles before the next begins.
    const BLIT_ROWS = 128;
    for (let y = 0; y < map!.h; y += BLIT_ROWS) {
      const count = Math.min(BLIT_ROWS, map!.h - y);
      kc.drawImage(labels.source, 0, y, map!.w, count, 0, y, map!.w, count);
      await nextTask();
    }
    // The ids land in slices of at most ID_SLICE_ROWS rows per task;
    // `ready` flips only after the last slice.
    const rows: LabelRows = {
      width: map!.w,
      height: map!.h,
      readRows: (y, count) => kc.getImageData(0, y, map!.w, count).data,
    };
    index = await loadCellIndex(rows);
    // The last slice settles in its own task too: canvas sizing, the comb
    // glow and layout run after a yield, never piled onto the final slice.
    await nextTask();
    // Back the lit/glow canvases at the displayed size, not the map size:
    // a phone header shows a fraction of the 1813px map, so painting it at
    // HALO wastes pixels on every frame. Never above HALO, never below a
    // quarter (past that the cells turn to mush).
    {
      const sz = size();
      const shown = Math.max(sz.w / map!.w, sz.h / map!.h);
      haloScale = Math.max(0.25, Math.min(HALO, shown * sz.dpr));
    }
    lit.width = glow.width = combGlow.width = Math.round(map!.w * haloScale);
    lit.height = glow.height = combGlow.height = Math.round(map!.h * haloScale);
    tiny.width = Math.max(1, Math.round(lit.width / BLUR_DOWN));
    tiny.height = Math.max(1, Math.round(lit.height / BLUR_DOWN));
    // The comb glow and the layout blit each settle in their own task:
    // back-to-back full-canvas draws shared one long task under throttle.
    await nextTask();
    cg.drawImage(img.source, 0, 0, combGlow.width, combGlow.height);
    await nextTask();
    layout();
    await nextTask();
    activeFlag = new Uint8Array(cells.length);
    // The first ignition's sprites are built here, one per yielded task,
    // so the first frames draw cached sprites instead of stalling on six
    // canvas creations inside a single animation frame.
    for (let i = 0; i < 6; i++) {
      seed((Math.random() * cells.length) | 0);
      await nextTask();
    }
    // Sprite creation shares no task: each build settles before the next.
    for (const k of [...active]) {
      store.get(k);
      await nextTask();
    }
    ready = true;
  });

  return {
    setNight() {},
    destroy() {
      unsubPointer();
      stopLoop();
      (canvas as ObservedCanvas).__ro?.disconnect?.();
      canvas.remove();
      layer.remove();
    },
  };
};
