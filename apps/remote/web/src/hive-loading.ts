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
  COMB_ALPHA,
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
import { easeDownloadLevels, settleToBase, stepLoaded, topUpLoaded } from "./hive-download.js";
import { paneFillOrder } from "./hive-progress.js";
import { scatter, seedGroups, visibleCells } from "./hive-seed.js";
import { hexRgb } from "./hive-color.js";

/** Which wait the hive covers: the live states and the offline shelf. */
/** "empty" is a shelf with no files: it behaves like "graphs". */
export type HiveLoadingMode = "connecting" | "retrying" | "graphs" | "offline" | "download" | "empty";

export interface HiveLoadingHandle {
  /** Replace the quiet secondary status line (never a headline). */
  setStatus(detail: string): void;
  /** Light cells in proportion to a download's share (0 to 1); it only grows. */
  setFill(fraction: number): void;
  /** The download failed: stop the comb and leave it still and dim. */
  stall(): void;
  /** Stop the comb and fade it out in place, then destroy. */
  dissolve(): void;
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
  /** Milliseconds of waiting before the status line shows; 0 shows it at once. */
  statusDelayMs?: number;
  /** Test hook: the comb image (skips the asset fetch). */
  comb?: { source: unknown; width: number; height: number };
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
/** The opening reveal grows from the touch (or centre) over this long. */
const OPEN_MS = 350;
const FADE_MS = 340;
const REDUCED_FADE_MS = 180;
const FADE_SLACK_MS = 20;
/** Visible lit cells below this trigger a new batch of groups... */
const LIT_FLOOR = 6;
/** ...at most one batch per this many milliseconds. */
const SEED_GAP_MS = 600;
/** Groups lit per top-up batch. */
const TOPUP_GROUPS = 6;
/** Before the first frame: rounds of unpainted steps, and the pairs seeded per round. */
const PRIME_ROUNDS = 6;
const PRIME_PAIRS = 2;
/** Last touch in client px: a hive mounted next opens from it. */
let lastTouch: { x: number; y: number } | null = null;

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
  // The status line stays empty until its delay passes (or a retry says
  // what is happening); the latest detail waits quietly until then.
  const statusDelay = opts.statusDelayMs ?? 0;
  let latestDetail = opts.initialStatus;
  let statusShown = statusDelay <= 0;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const paintStatus = (): void => {
    status.textContent = statusShown ? latestDetail : "";
  };
  const setStatus = (detail: string): void => {
    latestDetail = detail;
    if (detail.startsWith("retrying")) {
      statusShown = true;
    }
    paintStatus();
  };
  if (statusDelay > 0) {
    statusTimer = setTimeout(() => {
      statusTimer = null;
      statusShown = true;
      paintStatus();
    }, statusDelay);
  }
  paintStatus();
  stage.appendChild(canvases);
  stage.appendChild(status);
  host.appendChild(stage);

  let dissolving = false;
  let openFrame: number | null = null;
  const clearStatusTimer = (): void => {
    if (statusTimer !== null) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
  };
  const cancelOpening = (): void => {
    if (openFrame !== null) {
      cancelAnimationFrame(openFrame);
      openFrame = null;
    }
  };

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
    clearStatusTimer();
    cancelOpening();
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

  // Stop the comb at once and fade the stage out over the new terminal;
  // the pointer passes through it, so the terminal beneath takes input
  // meanwhile. The stage lifts out of the pane first: the snapshot path
  // clears the pane in the same tick (replaceChildren), which would cut
  // the fade before a frame paints.
  const dissolve = (): void => {
    if (destroyed || dissolving) {
      return;
    }
    dissolving = true;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      // Nothing visible to fade over a hidden pane: remove it at once,
      // rather than leave a relative stage in the body.
      destroy();
      return;
    }
    clearRippleTimers();
    clearStatusTimer();
    cancelOpening();
    stopLoop?.();
    stopLoop = null;
    stage.style.position = "fixed";
    stage.style.left = `${rect.left}px`;
    stage.style.top = `${rect.top}px`;
    stage.style.width = `${rect.width}px`;
    stage.style.height = `${rect.height}px`;
    stage.style.margin = "0";
    stage.style.zIndex = "5";
    if (stage.parentElement !== document.body) {
      document.body.appendChild(stage);
    }
    const fade = reduced ? REDUCED_FADE_MS : FADE_MS;
    stage.style.pointerEvents = "none";
    stage.style.transition = `opacity ${fade}ms ease-out`;
    stage.style.opacity = "0";
    setTimeout(destroy, fade + FADE_SLACK_MS);
  };

  // No 2d canvas, no honeycomb: the container and the truthful status
  // line still mount, and every handler below guards the missing state.
  // Geometry and state live before the handlers: stall()/setFill() run
  // before any canvas exists, so nothing they touch may be declared later.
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
  let comb: { source: unknown; width: number; height: number } | null = opts.comb ?? null;
  let ready = cells.length > 0;
  // Cells whose centre lies in the pane, recomputed on every layout.
  let visible: number[] = [];
  let lastSeed = -Infinity;
  let w = 0;
  let h = 0;
  // Download share: the lit cells grow from the centre as the fraction does.
  // The fraction only rises, so a restarted count never darkens the comb.
  let fraction = 0;
  let stalled = false;
  let order: number[] = [];
  let filled = new Uint8Array(0);
  const quietDownload = reduced && opts.mode === "download";
  // Set once the comb's canvases exist; without a 2d canvas the fill is inert.
  let filling = false;

  const setFill = (f: number): void => {
    if (!Number.isFinite(f) || stalled) {
      return;
    }
    fraction = Math.max(fraction, Math.min(1, f));
    if (filling) applyFill();
  };

  const stall = (): void => {
    if (destroyed || stalled) {
      return;
    }
    stalled = true;
    stopLoop?.();
    stopLoop = null;
    clearRippleTimers();
    stage.dataset["state"] = "stalled";
    // Settle to the dim base once; nothing is seeded. Without a 2d canvas
    // paintLit never runs on that path, so only settle the levels.
    settleToBase(cells, filled, vis, pulse);
    if (filling && w > 0 && h > 0) paintLit();
  };

  // The loaded set only grows up to the share; reduced motion paints at once.
  const applyFill = (): void => {
    if (!ready || cells.length === 0) {
      return;
    }
    topUpLoaded(order, filled, state, fraction);
    if (quietDownload) settleToBase(cells, filled, vis, pulse);
    if (reduced) {
      paintLit();
    }
  };

  const probe = document.createElement("canvas");
  const hasCanvas = makeCtx(probe) !== null;
  if (!hasCanvas) {
    return { setStatus, setFill, stall, dissolve, destroy };
  }

  const bg = document.createElement("canvas");
  const lit = document.createElement("canvas");
  const glow = document.createElement("canvas");
  const tiny = document.createElement("canvas");
  const combGlow = document.createElement("canvas");
  // The background fills the pane; lit and glow are placed over the comb's
  // own box in layout(), exactly like the header's canopy mount.
  bg.style.position = "absolute";
  bg.style.inset = "0";
  bg.style.width = "100%";
  bg.style.height = "100%";
  canvases.appendChild(bg);
  for (const el of [lit, glow]) {
    el.style.position = "absolute";
    canvases.appendChild(el);
  }
  const bc = makeCtx(bg);
  const lc = makeCtx(lit);
  const gc = makeCtx(glow);
  const tc = makeCtx(tiny);
  const cgc = makeCtx(combGlow);
  if (!bc || !lc || !gc || !tc || !cgc) {
    return { setStatus, setFill, stall, dissolve, destroy };
  }

  filling = true;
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
    bg.width = w;
    bg.height = h;
    if (!comb || mapW === 0) {
      return;
    }
    s = Math.max(w / mapW, h / mapH);
    ox = (w - mapW * s) / 2;
    oy = (h - mapH * s) / 2;
    const toPane = (x: number, y: number) => ({ x: ox + x * s, y: oy + y * s });
    visible = visibleCells(cells, w, h, toPane);
    if (opts.mode === "download") {
      order = paneFillOrder(visible, cells, toPane, w, h);
      if (filled.length !== cells.length) {
        filled = new Uint8Array(cells.length);
      }
      // The loaded area never shrinks: the kept fraction re-applies in the new order.
      applyFill();
    }
    bc.setTransform(1, 0, 0, 1, 0, 0);
    bc.globalAlpha = 1;
    bc.fillStyle = "#011d1c";
    bc.fillRect(0, 0, w, h);
    bc.globalAlpha = COMB_ALPHA;
    bc.drawImage(comb.source, ox, oy, mapW * s, mapH * s);
    bc.globalAlpha = 1;
    placeBuffers();
    // placeBuffers clears the lit canvas; reduced motion and a stalled
    // download have no loop to repaint it, so the levels are redrawn here.
    if (reduced || stalled) {
      paintLit();
    }
  };

  // Lit, glow and the glow source share one buffer in map units (HALO per
  // map px), shown over the comb's own box, so a cell's sprite lands on
  // its outline in the background at any pane size and pixel ratio.
  const placeBuffers = (): void => {
    const bufW = Math.max(1, Math.round(mapW * HALO));
    const bufH = Math.max(1, Math.round(mapH * HALO));
    for (const el of [lit, glow, combGlow]) {
      el.width = bufW;
      el.height = bufH;
    }
    for (const el of [lit, glow]) {
      el.style.left = `${ox}px`;
      el.style.top = `${oy}px`;
      el.style.width = `${mapW * s}px`;
      el.style.height = `${mapH * s}px`;
    }
    tiny.width = Math.max(1, Math.round(bufW / BLUR_DOWN));
    tiny.height = Math.max(1, Math.round(bufH / BLUR_DOWN));
    cgc.setTransform(1, 0, 0, 1, 0, 0);
    cgc.clearRect(0, 0, bufW, bufH);
    if (comb) {
      cgc.drawImage(comb.source, 0, 0, bufW, bufH);
    }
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

  // One automaton step: download masks it to the loaded cells, never seeded.
  const advance = (): void => {
    if (opts.mode === "download") stepLoaded(state, next, cells, filled);
    else stepCells(state, next, cells, Math.random);
    const tmp = state;
    state = next;
    next = tmp;
  };
  const litVisible = (): number => {
    let n = 0;
    for (const k of visible) {
      if (state[k] === ON) {
        n++;
      }
    }
    return n;
  };
  const seedVisible = (n: number): void => {
    for (const [a, b] of seedGroups(cells, visible, n)) {
      state[a] = ON;
      state[b] = ON;
    }
  };
  // The first frame shows lit and fading groups: unpainted rounds ease levels too.
  const primeMotion = (): void => {
    for (let round = 0; round < PRIME_ROUNDS; round++) {
      advance();
      seedVisible(PRIME_PAIRS);
      easeLevels(1);
    }
    seedVisible(PRIME_PAIRS);
  };
  // Reduced motion: a still, sparse scatter of softly lit cells, painted once.
  const paintScatter = (): void => {
    for (const [k, level] of scatter(visible)) {
      vis[k] = level;
    }
    paintLit();
  };
  const primeHive = (): void => {
    if (opts.mode === "download") {
      return;
    }
    if (reduced) {
      paintScatter();
    } else {
      primeMotion();
    }
  };

  let lastStep = 0;
  let lastDraw = 0;
  let lastMove = 0;
  let blank = true;

  const paintLit = (): void => {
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

  /** Eases every cell's level toward its state; true while any cell still shows. */
  const easeLevels = (steps: number): boolean => {
    // Download eases toward the lit edge over the dim base.
    if (opts.mode === "download") return easeDownloadLevels(cells, state, filled, vis, pulse, steps);
    let litAny = false;
    for (let k = 0; k < cells.length; k++) {
      if (!cells[k]) {
        continue;
      }
      const isLit = state[k] === ON;
      const target = isLit ? 0.55 : 0;
      const rate = target > vis[k] ? 0.5 : 0.08;
      vis[k] += (target - vis[k]) * (1 - Math.pow(1 - rate, steps));
      pulse[k] *= Math.pow(0.86, steps);
      if (vis[k] >= 0.01 || pulse[k] >= 0.01) {
        litAny = true;
      }
    }
    return litAny;
  };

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
      advance();
      lastStep = now;
      if (opts.mode !== "download" && litVisible() < LIT_FLOOR && now - lastSeed >= SEED_GAP_MS) {
        seedVisible(TOPUP_GROUPS);
        lastSeed = now;
      }
    }
    if (now - lastDraw < DRAW_MS) {
      return;
    }
    const steps = lastDraw ? Math.min((now - lastDraw) / 16.7, 6) : 1;
    lastDraw = now;
    const litAny = easeLevels(steps);
    if (!litAny && blank) {
      return;
    }
    blank = !litAny;
    paintLit();
  };

  const tap = (clientX: number, clientY: number): void => {
    if (destroyed || stalled || quietDownload) {
      return;
    }
    lastTouch = { x: clientX, y: clientY };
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
      // The fade runs over whatever this cell already shows, and leaves it so.
      const prior = vis[k];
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
        vis[k] = prior + (0.6 - prior) * (1 - t);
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

  // The reveal: a circle grows from the last touch (else the centre) until
  // it covers the pane. Reduced motion skips it, so the stage simply shows.
  const startOpening = (): void => {
    if (reduced) {
      return;
    }
    const rect = host.getBoundingClientRect();
    const origin = lastTouch
      ? { x: lastTouch.x - rect.left, y: lastTouch.y - rect.top }
      : { x: rect.width / 2, y: rect.height / 2 };
    const radius = Math.hypot(rect.width, rect.height);
    const start = performance.now();
    const grow = (now: number): void => {
      const t = Math.min(1, (now - start) / OPEN_MS);
      const eased = 1 - (1 - t) ** 3;
      canvases.style.clipPath =
        `circle(${(radius * eased).toFixed(1)}px at ${origin.x.toFixed(1)}px ${origin.y.toFixed(1)}px)`;
      if (t < 1) {
        openFrame = requestAnimationFrame(grow);
      } else {
        openFrame = null;
        canvases.style.clipPath = "";
      }
    };
    openFrame = requestAnimationFrame(grow);
  };
  startOpening();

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
        primeHive();
      },
    ).catch(() => {
      // Offline or missing assets: the flat deep stage and the truthful
      // status line still stand; taps simply find no comb.
    });
  } else {
    store = store ?? createSpriteStore(cells.length, buildSprite(TEAL));
    pulseStore = pulseStore ?? createSpriteStore(cells.length, buildSprite(PULSE_A));
    layout();
    primeHive();
  }

  return { setStatus, setFill, stall, dissolve, destroy };
}
