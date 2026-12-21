// SPDX-License-Identifier: Apache-2.0
// The tactile loading hive: a full-bleed Liquid Abyss honeycomb shown
// while the app waits (connecting, retrying, graphs, offline), built on
// the shared look kit's cellular automaton (packages/look/fondo/) instead
// of a parallel hexagon renderer. Tapping or dragging sends visible
// hexagonal light ripples across the hive; the real connection status
// stays available as a quiet secondary monospace line, and assistive
// technology reads it through role="status".

import {
  BLUR_DOWN,
  DRAW_MS,
  ON,
  STEP_MS,
  igniteRings,
  rippleRings,
  stepCells,
} from "../../../../packages/look/fondo/canopy.js";
import type { CanopyCell } from "../../../../packages/look/fondo/canopy.js";
import { loadCellIndex, lookupCell } from "../../../../packages/look/fondo/cell-map.js";
import type { CellIndex } from "../../../../packages/look/fondo/cell-map.js";
import { decodeImage, loop } from "../../../../packages/look/fondo/runtime.js";
import { createSpriteStore, drawCells, writeCellPixels } from "../../../../packages/look/fondo/sprites.js";
import type { SpriteStore } from "../../../../packages/look/fondo/sprites.js";
import { FONDO_ASSETS } from "./fondo.js";

/** Which wait the hive covers: the live states and the offline shelf. */
export type HiveLoadingMode = "connecting" | "retrying" | "graphs" | "offline";

export interface HiveLoadingHandle {
  /** Replace the quiet secondary status line (never a headline). */
  setStatus(detail: string): void;
  /** Cancel timers/frames, remove listeners, release canvas references. */
  destroy(): void;
}

/** The small slice of a 2d context the hive's frame loop needs. */
export interface HiveFrameCtx {
  globalAlpha: number;
  globalCompositeOperation: string;
  fillStyle: string;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
}

export interface HiveLoadingOptions {
  /** The real technical status, shown only as quiet secondary text. */
  initialStatus: string;
  mode: HiveLoadingMode;
  /** Asset base for celdas.json/png + panal.webp. Defaults to FONDO_ASSETS. */
  assetsBase?: string;
  /** Forced reduced-motion (tests); defaults to the media query. */
  reduced?: boolean;
  /** Test hook: synthetic geometry, skipping the asset fetch. */
  cells?: Array<CanopyCell | null>;
  /** Map size for test geometry (needed to build sprite pixels). */
  mapSize?: { w: number; h: number };
  /** Test hook: map a host-relative pointer position (CSS px) to a cell. */
  locate?: (x: number, y: number) => number;
  /** Test hook: build frame contexts (happy-dom has no canvas 2d). */
  createContext?: (canvas: HTMLCanvasElement) => HiveFrameCtx | null;
  /** Test hook: teal sprite store (happy-dom cannot build canvases). */
  sprites?: SpriteStore;
  /** Test hook: highlight sprite store for the tap pulse. */
  pulseSprites?: SpriteStore;
}

/** A tap's ripple: one ring per tick, so the wave visibly travels. */
const RING_DELAYS = [0, 60, 120];
/** Pointer moves ignite at most this often; taps always ignite. */
const MOVE_THROTTLE_MS = 48;
const TEAL = "#3fb8b0";
const PULSE_A = "#52fff6";
const PULSE_B = "#fde9ff";
const HALO = 0.5;

function hexRgb(hex: string): [number, number, number] {
  const parts = hex.match(/\w\w/g) as string[];
  const [r, g, b] = parts.map((x) => parseInt(x, 16));
  return [r ?? 0, g ?? 0, b ?? 0];
}

/** Soft edge-only fade: the center stays solid, never a punched hole. */
const EDGE_MASK =
  "radial-gradient(ellipse 120% 120% at 50% 45%, #000 55%, transparent 100%)";

export function mountHiveLoading(host: HTMLElement, opts: HiveLoadingOptions): HiveLoadingHandle {
  const reduced =
    opts.reduced ??
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const base = opts.assetsBase ?? FONDO_ASSETS;

  const stage = document.createElement("div");
  stage.className = "hive-loading";
  stage.dataset["mode"] = opts.mode;
  const canvases = document.createElement("div");
  canvases.className = "hive-canvases";
  canvases.style.setProperty("mask-image", EDGE_MASK);
  canvases.style.setProperty("-webkit-mask-image", EDGE_MASK);
  canvases.setAttribute("aria-hidden", "true");
  const status = document.createElement("p");
  status.className = "hive-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.textContent = opts.initialStatus;
  stage.appendChild(canvases);
  stage.appendChild(status);
  host.appendChild(stage);

  const makeCtx = opts.createContext ?? ((canvas: HTMLCanvasElement): HiveFrameCtx | null =>
    canvas.getContext("2d") as unknown as HiveFrameCtx | null);

  let destroyed = false;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let stopLoop: (() => void) | null = null;
  let onVisibility: (() => void) | null = null;
  let ro: ResizeObserver | null = null;

  const clearRippleTimers = (): void => {
    for (const t of timers) {
      clearTimeout(t);
    }
    timers = [];
  };

  const destroy = (): void => {
    if (destroyed) {
      return;
    }
    destroyed = true;
    clearRippleTimers();
    canvases.removeEventListener("pointerdown", onPointerDown);
    canvases.removeEventListener("pointermove", onPointerMove);
    stopLoop?.();
    stopLoop = null;
    if (onVisibility) {
      document.removeEventListener("visibilitychange", onVisibility);
      onVisibility = null;
    }
    ro?.disconnect();
    ro = null;
    stage.remove();
  };

  // No 2d canvas, no honeycomb: the container and the truthful status
  // line still mount, and every handler below guards the missing state.
  const probe = document.createElement("canvas");
  const hasCanvas = makeCtx(probe) !== null;
  if (!hasCanvas) {
    return { setStatus: (detail) => status.textContent = detail, destroy };
  }

  // Geometry: injected in tests, fetched from the kit's assets otherwise.
  let cells: Array<CanopyCell | null> = opts.cells ?? [];
  let mapW = opts.mapSize?.w ?? 0;
  let mapH = opts.mapSize?.h ?? 0;
  let index: CellIndex | null = null;
  let state = new Uint8Array(cells.length);
  let next = new Uint8Array(cells.length);
  let vis = new Float32Array(cells.length);
  let pulse = new Float32Array(cells.length);
  let store: SpriteStore | null = opts.sprites ?? null;
  let pulseStore: SpriteStore | null = opts.pulseSprites ?? null;
  let comb: { source: unknown; width: number; height: number } | null = null;
  let ready = cells.length > 0;

  const bg = document.createElement("canvas");
  const lit = document.createElement("canvas");
  const glow = document.createElement("canvas");
  const tiny = document.createElement("canvas");
  const combGlow = document.createElement("canvas");
  for (const el of [bg, lit, glow]) {
    el.style.position = "absolute";
    el.style.inset = "0";
    el.style.width = "100%";
    el.style.height = "100%";
    canvases.appendChild(el);
  }
  const bc = makeCtx(bg);
  const lc = makeCtx(lit);
  const gc = makeCtx(glow);
  const tc = makeCtx(tiny);
  const cgc = makeCtx(combGlow);
  if (!bc || !lc || !gc || !tc || !cgc) {
    return { setStatus: (detail) => status.textContent = detail, destroy };
  }

  let w = 0;
  let h = 0;
  let s = 1;
  let ox = 0;
  let oy = 0;

  const buildSprite = (color: string) => (n: number): HTMLCanvasElement | null => {
    const cell = cells[n];
    if (!cell || mapW === 0 || !index) {
      return null;
    }
    const sp = document.createElement("canvas");
    sp.width = cell.w;
    sp.height = cell.h;
    const sc = sp.getContext("2d");
    if (!sc) {
      return null;
    }
    const [r, g, b] = hexRgb(color);
    const img = sc.createImageData(cell.w, cell.h);
    writeCellPixels(img.data, cell, mapW, index.ids, n + 1, r, g, b);
    sc.putImageData(img, 0, 0);
    return sp;
  };

  const layout = (): void => {
    const rect = host.getBoundingClientRect();
    w = Math.max(0, Math.floor(rect.width));
    h = Math.max(0, Math.floor(rect.height));
    if (w === 0 || h === 0) {
      return;
    }
    for (const el of [bg, lit, glow]) {
      el.width = w;
      el.height = h;
    }
    if (!comb || mapW === 0) {
      return;
    }
    s = Math.max(w / mapW, h / mapH);
    ox = (w - mapW * s) / 2;
    oy = (h - mapH * s) / 2;
    bc.setTransform(1, 0, 0, 1, 0, 0);
    bc.fillStyle = "#011d1c";
    bc.fillRect(0, 0, w, h);
    bc.drawImage(comb.source, ox, oy, mapW * s, mapH * s);
    lit.width = glow.width = combGlow.width = Math.max(1, Math.round(mapW * s * HALO));
    lit.height = glow.height = combGlow.height = Math.max(1, Math.round(mapH * s * HALO));
    tiny.width = Math.max(1, Math.round(lit.width / BLUR_DOWN));
    tiny.height = Math.max(1, Math.round(lit.height / BLUR_DOWN));
    cgc.setTransform(1, 0, 0, 1, 0, 0);
    cgc.clearRect(0, 0, combGlow.width, combGlow.height);
    cgc.drawImage(comb.source, 0, 0, combGlow.width, combGlow.height);
  };

  const locate =
    opts.locate ??
    ((x: number, y: number): number => {
      if (!ready || mapW === 0) {
        return -1;
      }
      const ix = Math.floor((x - ox) / s);
      const iy = Math.floor((y - oy) / s);
      const direct = lookupCell(index, ix, iy);
      if (direct >= 0) {
        return direct;
      }
      // Fingers are imprecise and the comb has grout between cells: snap
      // a background hit to the nearest labelled cell within a finger's
      // slop (~10 css px) so taps in the cracks still send a ripple.
      const radius = Math.max(1, Math.ceil(10 / s));
      for (let r = 1; r <= radius; r++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) {
              continue;
            }
            const k = lookupCell(index, ix + dx, iy + dy);
            if (k >= 0) {
              return k;
            }
          }
        }
      }
      return -1;
    });

  const ignite = (k: number): void => {
    if (destroyed || !ready || k < 0 || k >= state.length || cells[k] === null) {
      return;
    }
    const rings = rippleRings(cells, k, 2);
    if (rings.length === 0) {
      return;
    }
    // Every ring lights ON (decaying naturally through TEAL -> DYING ->
    // off via stepCells) and flashes visible at once: the automaton steps
    // every STEP_MS, so a late ring could otherwise flip to DYING in the
    // same frame its timer fires, before the first paint ever sees it.
    RING_DELAYS.forEach((delay, i) => {
      const ring = rings[i];
      if (!ring) {
        return;
      }
      timers.push(
        setTimeout(() => {
          if (destroyed) {
            return;
          }
          igniteRings(state, [ring]);
          for (const cell of ring) {
            vis[cell] = Math.max(vis[cell], 0.55);
            pulse[cell] = Math.max(pulse[cell], 0.6);
          }
        }, delay),
      );
    });
  };

  let lastStep = 0;
  let lastDraw = 0;
  let lastMove = 0;
  let blank = true;

  const frame = (now: number): void => {
    if (destroyed || !ready) {
      return;
    }
    if (w === 0 || h === 0) {
      layout();
      if (w === 0 || h === 0) {
        return;
      }
    }
    if (now - lastStep > STEP_MS) {
      stepCells(state, next, cells, Math.random);
      const tmp = state;
      state = next;
      next = tmp;
      lastStep = now;
    }
    if (now - lastDraw < DRAW_MS) {
      return;
    }
    const steps = lastDraw ? Math.min((now - lastDraw) / 16.7, 6) : 1;
    lastDraw = now;
    let litAny = false;
    for (let k = 0; k < cells.length; k++) {
      if (!cells[k]) {
        continue;
      }
      const target = state[k] === ON ? 0.55 : 0;
      const rate = target > vis[k] ? 0.5 : 0.08;
      vis[k] += (target - vis[k]) * (1 - Math.pow(1 - rate, steps));
      pulse[k] *= Math.pow(0.86, steps);
      if (vis[k] >= 0.01 || pulse[k] >= 0.01) {
        litAny = true;
      }
    }
    if (!litAny && blank) {
      return;
    }
    blank = !litAny;
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.clearRect(0, 0, lit.width, lit.height);
    if (store) {
      drawCells(lc, store, cells, vis, HALO);
    }
    if (pulseStore) {
      lc.globalCompositeOperation = "lighter";
      drawCells(lc, pulseStore, cells, pulse, HALO);
      lc.globalCompositeOperation = "source-over";
    }
    tc.globalCompositeOperation = "copy";
    tc.drawImage(lit, 0, 0, tiny.width, tiny.height);
    gc.globalCompositeOperation = "copy";
    gc.drawImage(tiny, 0, 0, glow.width, glow.height);
    gc.globalCompositeOperation = "source-in";
    gc.drawImage(combGlow, 0, 0, glow.width, glow.height);
  };

  const tap = (clientX: number, clientY: number): void => {
    if (destroyed) {
      return;
    }
    const rect = canvases.getBoundingClientRect();
    const k = locate(clientX - rect.left, clientY - rect.top);
    if (k < 0) {
      return;
    }
    if (reduced) {
      // Static comb, one gentle cell fade: no continuous stepping.
      if (k >= state.length || !cells[k]) {
        return;
      }
      vis[k] = 0.6;
      pulse[k] = 1;
      if (store) {
        drawCells(lc, store, cells, vis, HALO);
      }
      const start = performance.now();
      const fade = (now: number): void => {
        if (destroyed) {
          return;
        }
        const t = Math.min(1, (now - start) / 500);
        vis[k] = 0.6 * (1 - t);
        pulse[k] = 1 - t;
        lc.setTransform(1, 0, 0, 1, 0, 0);
        lc.clearRect(0, 0, lit.width, lit.height);
        if (store) {
          drawCells(lc, store, cells, vis, HALO);
        }
        if (t < 1) {
          requestAnimationFrame(fade);
        }
      };
      requestAnimationFrame(fade);
      return;
    }
    ignite(k);
  };

  function onPointerDown(ev: Event): void {
    const pe = ev as PointerEvent;
    if (typeof pe.clientX !== "number") {
      return;
    }
    lastMove = performance.now();
    tap(pe.clientX, pe.clientY);
  }
  function onPointerMove(ev: Event): void {
    const pe = ev as PointerEvent;
    if (typeof pe.clientX !== "number") {
      return;
    }
    const now = performance.now();
    if (now - lastMove < MOVE_THROTTLE_MS) {
      return;
    }
    lastMove = now;
    tap(pe.clientX, pe.clientY);
  }
  bg.style.touchAction = "none";
  lit.style.touchAction = "none";
  glow.style.touchAction = "none";
  canvases.addEventListener("pointerdown", onPointerDown);
  canvases.addEventListener("pointermove", onPointerMove);

  onVisibility = (): void => {
    // The loop below already pauses stepping while hidden; the ripple
    // timers go too, so no wave fires mid-hide and lands late.
    if (document.hidden === true) {
      clearRippleTimers();
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => layout());
    ro.observe(host);
  }

  if (!reduced) {
    stopLoop = loop(host, frame);
  }

  if (!ready) {
    const cleanBase = base.endsWith("/") ? base : `${base}/`;
    Promise.all([fetch(cleanBase + "celdas.json").then((r) => r.json()), decodeImage(cleanBase + "celdas.png"), decodeImage(cleanBase + "panal.webp")]).then(
      async ([map, labels, img]) => {
        if (destroyed) {
          return;
        }
        mapW = map.w;
        mapH = map.h;
        cells = map.cells;
        state = new Uint8Array(cells.length);
        next = new Uint8Array(cells.length);
        vis = new Float32Array(cells.length);
        pulse = new Float32Array(cells.length);
        store = createSpriteStore(cells.length, buildSprite(TEAL));
        const alt = (n: number): HTMLCanvasElement | null =>
          buildSprite(n % 2 === 0 ? PULSE_A : PULSE_B)(n);
        pulseStore = createSpriteStore(cells.length, alt);
        const k = document.createElement("canvas");
        k.width = mapW;
        k.height = mapH;
        const kc = k.getContext("2d");
        if (!kc) {
          return;
        }
        kc.drawImage(labels.source as CanvasImageSource, 0, 0);
        const rows = {
          width: mapW,
          height: mapH,
          readRows: (y: number, count: number) => kc.getImageData(0, y, mapW, count).data,
        };
        index = await loadCellIndex(rows);
        if (destroyed) {
          return;
        }
        comb = img;
        ready = true;
        layout();
        if (!reduced) {
          // A few idle cells so the hive breathes before the first tap.
          for (let i = 0; i < 4; i++) {
            const c = (Math.random() * cells.length) | 0;
            if (cells[c]) {
              state[c] = ON;
            }
          }
        }
      },
    ).catch(() => {
      // Offline or missing assets: the flat deep stage and the truthful
      // status line still stand; taps simply find no comb.
    });
  } else {
    store = store ?? createSpriteStore(cells.length, buildSprite(TEAL));
    pulseStore = pulseStore ?? createSpriteStore(cells.length, buildSprite(PULSE_A));
    layout();
  }

  return {
    setStatus: (detail: string): void => {
      status.textContent = detail;
    },
    destroy,
  };
}
