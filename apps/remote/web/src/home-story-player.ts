// SPDX-License-Identifier: Apache-2.0
// The story's player: one clock, one paint per frame. The clock runs only
// while the story is on, on screen and the page is visible; a segment, a
// swipe or an arrow key seeks it. Each paint places the photos, the one live
// screen, the terminal lines, the graph, the scene text and the scene bar.

import {
  OLD_SCREEN,
  PHONE_SCREEN,
  SCENE_SEEKS,
  SCENE_STARTS,
  STORY_END,
  type Box,
  type StageView,
  camera,
  clamp,
  mix,
  placeBox,
  progressAt,
  sceneAt,
  screenZoom,
  smooth,
} from "./home-story-timeline.js";
import { HOME_STORY_ASK_HTML, HOME_STORY_TERM } from "./home-story-copy.js";

/** The parts of the story the player paints and listens to. */
export interface StoryParts {
  stage: HTMLElement;
  photos: HTMLElement[];
  beats: HTMLElement[];
  device: HTMLElement;
  rail: HTMLElement;
  term: HTMLElement;
  nodes: HTMLElement;
  pulse: SVGCircleElement;
  back: SVGPathElement;
  sheet: HTMLElement;
  touch: HTMLElement;
  night: HTMLElement;
  glass: HTMLElement;
  shine: HTMLElement;
  segments: HTMLElement[];
  play: HTMLButtonElement;
}

export interface StoryPlayer {
  start(): void;
}

/** Each scene's text window on the progress scale: [enter, leave]. */
const BEAT_WINDOWS: readonly (readonly [number, number])[] = [
  [-1, 0.075], [0.15, 0.29], [0.335, 0.475], [0.545, 0.68], [0.745, 0.855], [0.93, 2],
];
/** Graph nodes' centres on the graph pane's y axis: write, build, review, ship. */
const GRAPH_Y: readonly number[] = [40, 124, 222, 320];
/** The graph's pulse walks these node pairs, in order. */
const GRAPH_PATH: readonly (readonly [number, number])[] = [[0, 1], [1, 2], [2, 1], [1, 2], [2, 3]];
const PLAY_ICON = '<svg viewBox="0 0 14 14"><path d="M3 1l10 6-10 6z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 14 14"><path d="M2 1h3.5v12H2zM8.5 1H12v12H8.5z"/></svg>';
const STORY_LAST_SECOND = 32.4;

interface TermRow {
  el: HTMLElement;
  text: string;
  ask: boolean;
}

function at<T>(list: readonly T[], index: number, fallback: T): T {
  return list[index] ?? fallback;
}

function measure(stage: HTMLElement): StageView {
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const wide = width >= 900;
  const low = !wide && height < 766;
  stage.classList.toggle("low", low);
  return { wide, low, width, height };
}

function buildTerm(term: HTMLElement): TermRow[] {
  return HOME_STORY_TERM.map(([cls, text]) => {
    const el = document.createElement("div");
    if (cls === "ask") {
      el.className = "home-story-ask";
      el.innerHTML = HOME_STORY_ASK_HTML;
      term.append(el);
      return { el, text: "", ask: true };
    }
    el.className = cls;
    term.append(el);
    return { el, text, ask: false };
  });
}

/** How many terminal rows are out so far, at a progress and clock reading. */
function visibleRows(p: number, clock: number, still: boolean): number {
  let rows = p < 0.02 ? (still ? 11 : Math.min(12, 6 + clock * 2)) : 12;
  if (p > 0.09) rows = Math.max(rows, mix(12, 15.99, clamp((p - 0.09) / 0.22)));
  if (p > 0.428) rows = Math.max(rows, mix(16, 20, clamp((p - 0.428) / 0.062)));
  return rows;
}

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Build the player over the rendered story; the story starts by itself. */
export function createPlayer(parts: StoryParts, still = prefersReducedMotion()): StoryPlayer {
  const rows = buildTerm(parts.term);
  const approve = parts.term.querySelector<HTMLElement>(".home-story-ask i");
  const graphNodes = [...parts.nodes.querySelectorAll<SVGGElement>("g")];
  let view = measure(parts.stage);
  let clock = still ? SCENE_SEEKS[0] ?? 0 : 0;
  let on = !still;
  let seen = true;
  let last: number | null = null;
  let swipeFrom: { x: number; y: number } | null = null;
  const life = new AbortController();
  let observer: IntersectionObserver | null = null;

  function seek(scene: number): void {
    const index = (scene + SCENE_STARTS.length) % SCENE_STARTS.length;
    clock = on ? at(SCENE_STARTS, index, 0) + (index > 0 ? 0.4 : 0) : at(SCENE_SEEKS, index, 0);
    paint();
  }

  function updatePlay(): void {
    parts.play.innerHTML = on ? PAUSE_ICON : PLAY_ICON;
    parts.play.setAttribute("aria-label", on ? "Pause" : "Play");
  }

  function paintBar(): void {
    parts.segments.forEach((segment, i) => {
      const from = at(SCENE_STARTS, i, 0);
      const to = at(SCENE_STARTS, i + 1, STORY_LAST_SECOND);
      segment.style.setProperty("--f", String(clamp((clock - from) / (to - from))));
    });
  }

  function paintTerm(p: number, still_: boolean): void {
    const n = visibleRows(p, clock, still_);
    const askOpen = p > 0.325 && p < 0.425;
    rows.forEach((row, i) => {
      if (row.ask) {
        row.el.style.display = askOpen ? "" : "none";
        return;
      }
      const show = i < n;
      row.el.style.display = show ? "" : "none";
      if (show) row.el.textContent = row.text.slice(0, Math.ceil((n - i) * row.text.length * 1.6));
    });
  }

  function paintGraph(p: number): void {
    const gp = clamp((p - 0.57) / 0.115);
    const k = clamp(Math.floor(gp * 5), 0, 4);
    const u = clamp(gp * 5 - k);
    const [a, b] = at(GRAPH_PATH, k, [0, 0]);
    const e2 = u * u * (3 - 2 * u);
    parts.pulse.setAttribute("cx", String(k === 2 ? 104 - Math.sin(e2 * Math.PI) * 62 : 104));
    parts.pulse.setAttribute("cy", String(mix(at(GRAPH_Y, a, 0), at(GRAPH_Y, b, 0), e2)));
    parts.pulse.style.opacity = gp > 0 && gp < 1 ? "1" : "0";
    parts.back.style.opacity = gp > 0.38 ? "1" : "0.15";
    const done = [gp > 0.06, gp > 0.2 && !(gp > 0.4 && gp < 0.62), gp > 0.82, gp >= 0.985];
    graphNodes.forEach((node, i) => {
      const active = i === 2 && gp > 0.38 && gp < 0.8;
      const circle = node.querySelector("circle");
      const mark = node.querySelector("path");
      circle?.setAttribute("fill", done[i] ? "#1ffff3" : active ? "#ffb454" : "#021513");
      mark?.setAttribute("opacity", done[i] ? "1" : "0");
    });
  }

  function paintBeats(p: number): void {
    parts.beats.forEach((el, i) => {
      const [enter, leave] = at(BEAT_WINDOWS, i, [0, 0]);
      const shown = i > 0 ? smooth(p, enter - 0.025, enter + 0.015) : 1;
      const gone = smooth(p, leave - 0.015, leave + 0.025);
      const opacity = shown * (1 - gone);
      const y = (1 - shown) * 24 - gone * 24;
      el.style.opacity = String(opacity);
      el.style.transform = view.wide ? `translateY(calc(-50% + ${y}px))` : `translateY(${y}px)`;
      el.style.pointerEvents = opacity > 0.6 ? "auto" : "none";
      el.style.visibility = opacity < 0.01 ? "hidden" : "visible";
    });
  }

  function paintPhotos(p: number, cams: { oldAt: ReturnType<typeof camera>; phone: ReturnType<typeof camera>; dawn: ReturnType<typeof camera>; }): void {
    const fade = 1 - smooth(p, 0.865, 0.92);
    const opacity = [
      1 - smooth(p, 0.13, 0.215),
      smooth(p, 0.12, 0.205) * fade,
      smooth(p, 0.5, 0.57) * fade,
      smooth(p, 0.695, 0.765) * fade,
      smooth(p, 0.88, 0.95),
    ];
    parts.photos.forEach((el, i) => {
      const cam = i === 0 ? cams.oldAt : i === 4 ? cams.dawn : cams.phone;
      const up = i > 0 && i < 4 ? (1 - smooth(p, 0.12, 0.225)) * 150 + smooth(p, 0.865, 0.93) * 150 : 0;
      el.style.opacity = String(at(opacity, i, 0));
      el.style.visibility = at(opacity, i, 0) < 0.004 ? "hidden" : "visible";
      el.style.transform = `translate(${cam[0]}px,${cam[1] + up}px) scale(${cam[2]})`;
    });
  }

  function paintDevice(p: number, cams: { oldAt: ReturnType<typeof camera>; phone: ReturnType<typeof camera>; dawn: ReturnType<typeof camera>; }, go: number, ho: number): { box: Box; zoom: number } {
    const g1 = go * (1 - ho);
    const mid = Math.sin(g1 * Math.PI);
    const desk = p < 0.5 ? cams.oldAt : cams.dawn;
    const from = placeBox(desk, OLD_SCREEN);
    const to = placeBox(cams.phone, PHONE_SCREEN);
    const [x, top, w, h] = from.map((v, i) => mix(v, at(to, i, v), g1));
    const y = (top ?? 0) - mid * 16;
    const width = w ?? 0;
    const height = h ?? 0;
    parts.device.style.transform = `translate(${x ?? 0}px,${y}px) rotate(${mid * (ho > 0 ? 4 : -4)}deg)`;
    parts.device.style.width = `${width}px`;
    parts.device.style.height = `${height}px`;
    parts.device.style.borderRadius = `${mix(width * 0.035, width * 0.105, g1)}px`;
    parts.device.style.boxShadow = `0 0 ${mid * 70}px rgba(31,255,243,${mid * 0.35}), inset 0 0 ${mix(26, 0, g1)}px #000`;
    parts.glass.style.opacity = String(1 - g1);
    parts.shine.style.opacity = String(g1);
    return { box: [x ?? 0, y, width, height], zoom: screenZoom(mix(desk[2], cams.phone[2], g1)) };
  }

  /** Lay the screens out at their design size and scale them onto the glass. */
  function paintRail(p: number, zoom: number): void {
    const cut = smooth(p, 0.515, 0.57) + smooth(p, 0.705, 0.76) + smooth(p, 0.86, 0.9);
    // An unmeasured stage has no positive scale: leave the screens unscaled.
    const k = zoom > 0 ? zoom : 1;
    parts.rail.style.width = `${400 / k}%`;
    parts.rail.style.height = `${100 / k}%`;
    parts.rail.style.transform = `scale(${k}) translateX(${-cut * 25}%)`;
  }

  function paintFinger(p: number, screen: Box): void {
    let tx = 0;
    let ty = 0;
    let opacity = 0;
    let scale = 1;
    if (p > 0.375 && p < 0.43 && approve !== null) {
      const q = (p - 0.375) / 0.055;
      const b = approve.getBoundingClientRect();
      const o = parts.stage.getBoundingClientRect();
      if (b.width) {
        tx = b.left - o.left + b.width / 2;
        ty = b.top - o.top + b.height / 2;
        opacity = smooth(q, 0.1, 0.4);
        scale = 1.5 - 0.7 * smooth(q, 0.2, 0.7);
      }
    }
    for (const [from, to] of [[0.5, 0.575], [0.69, 0.765]] as const) {
      if (p > from && p < to) {
        const q = (p - from) / (to - from);
        tx = screen[0] + screen[2] * mix(0.86, 0.12, smooth(q, 0.2, 0.85));
        ty = screen[1] + screen[3] * 0.6;
        opacity = smooth(q, 0, 0.18) * (1 - smooth(q, 0.82, 1));
      }
    }
    parts.touch.style.opacity = String(opacity);
    parts.touch.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`;
  }

  function paint(): void {
    const p = progressAt(clock);
    const go = smooth(p, 0.085, 0.225);
    const ho = smooth(p, 0.865, 0.955);
    const cams = {
      oldAt: camera(view, false, 1 + go * 0.22),
      phone: camera(view, true, 1.03 + 0.03 * Math.sin(clamp((p - 0.2) / 0.68) * Math.PI * 3) * (still ? 0 : 1)),
      dawn: camera(view, false, 1 + (1 - ho) * 0.22),
    };
    paintPhotos(p, cams);
    const screen = paintDevice(p, cams, go, ho);
    paintRail(p, screen.zoom);
    paintTerm(p, still);
    paintGraph(p);
    parts.sheet.style.transform = `translateY(${(1 - smooth(p, 0.785, 0.825)) * 130}%)`;
    paintFinger(p, screen.box);
    parts.night.style.opacity = String(Math.max(clamp((clock - STORY_LAST_SECOND) / 1), on ? 1 - clamp(clock / 0.7) : 0));
    paintBeats(p);
    paintBar();
  }

  /** Stop the clock and drop every listener once the story has left the page. */
  function retire(): void {
    life.abort();
    observer?.disconnect();
  }

  function frame(now: number): void {
    if (!parts.stage.isConnected) {
      retire();
      return;
    }
    const elapsed = last === null ? 0 : Math.min(60, now - last);
    last = now;
    if (on && seen && !document.hidden) clock += elapsed / 1000;
    if (clock >= STORY_END) clock = 0;
    paint();
    globalThis.requestAnimationFrame(frame);
  }

  function listen(): void {
    const { signal } = life;
    parts.play.addEventListener(
      "click",
      () => {
        on = !on;
        updatePlay();
      },
      { signal },
    );
    parts.segments.forEach((segment, i) => segment.addEventListener("click", () => seek(i), { signal }));
    parts.stage.addEventListener(
      "pointerdown",
      (ev) => {
        swipeFrom = (ev.target as Element).closest("button") ? null : { x: ev.clientX, y: ev.clientY };
      },
      { signal },
    );
    parts.stage.addEventListener(
      "pointerup",
      (ev) => {
        if (swipeFrom === null) return;
        const dx = ev.clientX - swipeFrom.x;
        const dy = ev.clientY - swipeFrom.y;
        swipeFrom = null;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.3) seek(sceneAt(clock) + (dx < 0 ? 1 : -1));
      },
      { signal },
    );
    globalThis.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "ArrowRight") seek(sceneAt(clock) + 1);
        if (ev.key === "ArrowLeft") seek(sceneAt(clock) - 1);
      },
      { signal },
    );
    globalThis.addEventListener(
      "resize",
      () => {
        view = measure(parts.stage);
        paint();
      },
      { signal },
    );
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(
        (entries) => {
          seen = entries[0]?.isIntersecting ?? false;
        },
        { threshold: 0.35 },
      );
      observer.observe(parts.stage);
    }
  }

  return {
    start(): void {
      listen();
      updatePlay();
      paint();
      if (typeof globalThis.requestAnimationFrame === "function") globalThis.requestAnimationFrame(frame);
    },
  };
}
