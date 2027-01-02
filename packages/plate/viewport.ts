// SPDX-License-Identifier: Apache-2.0
/**
 * The plate viewport: the transform math and the DOM behaviour of the one
 * pan-and-zoom canvas both the catalogue and the remote draw a graph on.
 *
 * The math is plain numbers with no DOM. Coordinates: the client paints the
 * svg with `translate(x, y) scale(z)` from a `0 0` origin, so a content
 * point `(cx, cy)` lands on viewport point `(x + cx * z, y + cy * z)`. The
 * zoom is relative to the fit scale: 0.25× to 4× of it. A pan is always
 * clamped so the content covers the viewport's centre — the drawing can
 * never be pushed out of sight.
 *
 * The viewer mounts on a server-rendered `figure.plate[data-plate]` and adds
 * the stage behaviour: pointer drags pan in both axes, pinch and Ctrl/⌘ +
 * wheel zoom around the pointer, plain wheel scrolls the page, and the
 * overlaid controls (zoom out, zoom in, Fit) plus the keyboard (`+`, `-`,
 * `0`, arrows) drive the same view. `replaceSvg` swaps the drawing under a
 * live view, so a pushed state never resets pan or zoom.
 */
import { clipForChar } from "./units.js";
import { TYPE } from "./vocabulary.js";

export interface PlateSize {
  w: number;
  h: number;
}

export interface PlateView {
  x: number;
  y: number;
  z: number;
}

/** The four control strings the viewer renders. */
export interface PlateLabels {
  zoomOut: string;
  zoomIn: string;
  fit: string;
  fitLabel: string;
}

/** A mounted viewport: replace its drawing, or take it down again. */
export interface PlateViewer {
  /** Swap the figure's svg, keeping the current view when the size is unchanged. */
  replaceSvg(html: string): void;
  /** Remove every listener, the controls and the live state. */
  dispose(): void;
}

/** The zoom range, as multiples of the fit scale. */
export const ZOOM_MIN_REL = 0.25;
export const ZOOM_MAX_REL = 4;

/** One keyboard/button zoom step. */
export const ZOOM_STEP = 1.25;

/** One arrow-key pan, in viewport pixels. */
export const PAN_STEP = 48;

/** The scale that fits the whole content inside the viewport. */
export function fitScale(content: PlateSize, viewport: PlateSize): number {
  if (content.w <= 0 || content.h <= 0 || viewport.w <= 0 || viewport.h <= 0) {
    return 1;
  }
  return Math.min(viewport.w / content.w, viewport.h / content.h);
}

/** Clamp a zoom to the fit-relative range. */
export function clampZoom(z: number, fit: number): number {
  if (!Number.isFinite(z) || !Number.isFinite(fit) || fit <= 0) {
    return fit > 0 ? fit : 1;
  }
  return Math.min(fit * ZOOM_MAX_REL, Math.max(fit * ZOOM_MIN_REL, z));
}

/** The fit view: the whole content visible, centred in the viewport. */
export function fitView(content: PlateSize, viewport: PlateSize): PlateView {
  const z = fitScale(content, viewport);
  return {
    x: (viewport.w - content.w * z) / 2,
    y: (viewport.h - content.h * z) / 2,
    z,
  };
}

/**
 * Zoom by a factor around one viewport point: the content point under it
 * stays under it. The zoom clamps to the fit-relative range, and the pan
 * clamps so the content still covers the viewport centre.
 */
export function zoomAround(
  view: PlateView,
  fit: number,
  factor: number,
  px: number,
  py: number,
  content: PlateSize,
  viewport: PlateSize,
): PlateView {
  if (!(view.z > 0) || !Number.isFinite(factor) || factor <= 0) {
    return { ...view };
  }
  const z = clampZoom(view.z * factor, fit);
  const k = z / view.z;
  return clampPan({ x: px - (px - view.x) * k, y: py - (py - view.y) * k, z }, content, viewport);
}

/**
 * Clamp a pan so the content covers the viewport's centre: the centre in
 * content coordinates must lie inside the content box.
 */
export function clampPan(view: PlateView, content: PlateSize, viewport: PlateSize): PlateView {
  const cx = viewport.w / 2;
  const cy = viewport.h / 2;
  return {
    x: Math.min(cx, Math.max(cx - content.w * view.z, view.x)),
    y: Math.min(cy, Math.max(cy - content.h * view.z, view.y)),
    z: view.z,
  };
}

/** Pan by a viewport-pixel delta, clamped to the centre rule. */
export function panBy(
  view: PlateView,
  dx: number,
  dy: number,
  content: PlateSize,
  viewport: PlateSize,
): PlateView {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { ...view };
  }
  return clampPan({ x: view.x + dx, y: view.y + dy, z: view.z }, content, viewport);
}

/** The viewport's live size, in CSS pixels. */
function viewportOf(figure: HTMLElement): PlateSize {
  return { w: figure.clientWidth, h: figure.clientHeight };
}

/** The svg's intrinsic size, from its own width/height attributes. */
function contentOf(svg: Element): PlateSize | null {
  const w = Number(svg.getAttribute("width"));
  const h = Number(svg.getAttribute("height"));
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

/** The viewer's whole mutable state; the svg is swapped by `replaceSvg`. */
interface State {
  figure: HTMLElement;
  svg: SVGSVGElement;
  content: PlateSize;
  view: PlateView;
  fit: number;
  minLabelPx: number | undefined;
  /** True once the person zooms or moves the drawing; stops the autofit. */
  userMoved: boolean;
  pointers: Map<number, { x: number; y: number }>;
  pinchPrev: number | null;
  pan: { id: number; startX: number; startY: number; viewX: number; viewY: number } | null;
}

/** Paint the view: the svg keeps its intrinsic layout box and moves under it. */
function apply(state: State): void {
  const { x, y, z } = state.view;
  state.svg.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  const min = state.minLabelPx;
  const unit = min === undefined ? null : pxPerUnitOf(state.svg, state.content);
  if (min === undefined || unit === null || !(z > 0)) {
    state.figure.classList.remove("is-labels-small");
    state.figure.style.removeProperty("--plate-label-min-vb");
    return;
  }
  const s = unit * z;
  const small = s * PLATE_LABEL_PX < min;
  state.figure.classList.toggle("is-labels-small", small);
  if (small && s > 0) {
    const vb = Math.ceil((min / s) * 100) / 100;
    state.figure.style.setProperty("--plate-label-min-vb", `${vb}px`);
  } else {
    state.figure.style.removeProperty("--plate-label-min-vb");
  }
  refitTitles(state.figure, state.svg);
  seatCurrentLabel(state);
}

/** A measured box: a label rect or an obstruction, in screen pixels. */
export interface SeatRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The clearance the current node's name keeps from ensemble boxes and
 * other names, in screen pixels. The browser suite tolerates half a pixel
 * of touching rects; the seat keeps a full one.
 */
export const LABEL_SEAT_PX = 1;

function touches(a: SeatRect, b: SeatRect, margin: number): boolean {
  return (
    a.left < b.right - margin &&
    b.left < a.right - margin &&
    a.top < b.bottom - margin &&
    b.top < a.bottom - margin
  );
}

function rectOf(el: Element): SeatRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/**
 * How far (screen pixels, negative moves left) the label must travel to
 * clear every block it vertically overlaps: the smaller of the left and
 * right escapes, each with LABEL_SEAT_PX to spare. Null when the label
 * already clears them all.
 */
export function seatShift(label: SeatRect, blocks: SeatRect[]): number | null {
  if (label.right <= label.left || label.bottom <= label.top) {
    return null;
  }
  let left = 0;
  let right = 0;
  for (const block of blocks) {
    if (block.right <= block.left || block.bottom <= block.top) {
      continue;
    }
    if (label.top >= block.bottom - LABEL_SEAT_PX || block.top >= label.bottom - LABEL_SEAT_PX) {
      continue;
    }
    // A block the label already clears on one side stays clear riding
    // further that way, so only the other escape must account for it.
    if (block.right + LABEL_SEAT_PX > label.left) {
      left = Math.max(left, label.right - block.left + LABEL_SEAT_PX);
    }
    if (label.right + LABEL_SEAT_PX > block.left) {
      right = Math.max(right, block.right - label.left + LABEL_SEAT_PX);
    }
  }
  if (left <= 0 && right <= 0) {
    return null;
  }
  return left <= right ? -left : right;
}

/**
 * Seat the current node's name clear of ensemble boxes and other names.
 * The layout spaces ranks for the base type size, but the small mode
 * enlarges the live name past the layout metrics (eleven screen pixels
 * minimum), so a name next to a wide ensemble can cross its box edge.
 * After every paint the viewer measures the live rects and nudges the
 * name sideways — the smaller escape first, then the other side, then
 * above the node — keeping the placement that clears everything, and
 * restoring the layout geometry when none does. Pans re-run the same
 * measurement, which is stable because the seat resets to the layout
 * geometry before measuring.
 */
function seatCurrentLabel(state: State): void {
  const label = state.svg.querySelector('g.node[data-current="true"] .label');
  if (label === null || !(label instanceof SVGTextElement)) {
    return;
  }
  const host = label.closest("g.node");
  const cx = Number(host?.getAttribute("data-cx"));
  const cy = Number(host?.getAttribute("data-cy"));
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    return;
  }
  const home = (): void => {
    label.setAttribute("x", String(cx));
    label.setAttribute("y", String(cy));
    label.setAttribute("dy", String(TYPE.labelDy));
    label.setAttribute("text-anchor", "middle");
  };
  home();
  const unit = pxPerUnitOf(state.svg, state.content);
  if (unit === null || !(unit > 0) || !(state.view.z > 0)) {
    return;
  }
  const toUnits = (px: number): number => px / (unit * state.view.z);
  // Only what the eye sees blocks the name: hidden small-mode texts keep
  // their boxes (opacity never moves them), so the seat must ignore them
  // or it dodges ghosts and can finish parked on a visible box.
  const blocks: SeatRect[] = [
    ...state.svg.querySelectorAll(".group-box"),
    ...state.svg.querySelectorAll("text"),
  ]
    .filter((el) => el !== label && getComputedStyle(el).opacity !== "0")
    .map(rectOf);
  const clear = (): boolean => {
    const lr = rectOf(label);
    return !blocks.some((block) => touches(lr, block, LABEL_SEAT_PX));
  };
  if (rectOf(label).right <= rectOf(label).left) {
    return;
  }
  if (clear()) {
    return;
  }
  const shift = seatShift(rectOf(label), blocks);
  const rides: Array<() => void> = [];
  if (shift !== null && shift < 0) {
    rides.push(() => label.setAttribute("x", String(cx + toUnits(shift))));
    rides.push(() => label.setAttribute("x", String(cx - toUnits(shift))));
  } else if (shift !== null) {
    rides.push(() => label.setAttribute("x", String(cx + toUnits(shift))));
    rides.push(() => label.setAttribute("x", String(cx - toUnits(shift))));
  }
  rides.push(() => label.setAttribute("dy", String(-TYPE.labelDy)));
  for (const ride of rides) {
    home();
    ride();
    if (clear()) {
      return;
    }
  }
  home();
}

/** Make every drawn node and ensemble member keyboard-focusable. */
function focusable(svg: SVGSVGElement): void {
  for (const el of svg.querySelectorAll("g.node, g.member")) {
    if (!el.hasAttribute("tabindex")) {
      el.setAttribute("tabindex", "0");
    }
  }
}

/** Refit around the live viewport and paint. */
function fit(state: State): void {
  const viewport = viewportOf(state.figure);
  state.fit = fitScale(state.content, viewport);
  state.view = fitView(state.content, viewport);
  state.userMoved = false;
  apply(state);
}

/**
 * Refit on open and whenever the window changes size, but only while the
 * person has not zoomed or moved the drawing: any drag, wheel zoom or
 * button sets `userMoved` and stops the autofit.
 */
function fitOnResize(state: State): void {
  if (!state.userMoved) {
    fit(state);
    return;
  }
  const viewport = viewportOf(state.figure);
  state.fit = fitScale(state.content, viewport);
  state.view = clampPan(
    { ...state.view, z: clampZoom(state.view.z, state.fit) }, state.content, viewport,
  );
  apply(state);
}

/** One control button: a 44 px target with its accessible name. */
function control(label: string, text: string, run: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    run();
  });
  return button;
}

/** The smallest label type size in viewBox units (member and group subtitles). */
export const PLATE_LABEL_PX = 1.9;

/** ViewBox width of a plate svg, or null when it cannot be read. */
function viewBoxOf(svg: Element): PlateSize | null {
  const raw = svg.getAttribute("viewBox");
  if (raw === null) {
    return null;
  }
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const w = parts[2] ?? 0;
  const h = parts[3] ?? 0;
  return w > 0 && h > 0 ? { w, h } : null;
}

/** Pixels per viewBox unit for a sized svg. */
function pxPerUnitOf(svg: Element, content: PlateSize): number | null {
  const vb = viewBoxOf(svg);
  if (vb === null || vb.w <= 0) {
    return null;
  }
  return content.w / vb.w;
}

/**
 * Re-clip ensemble titles to the zoom: the layout clips each title to its
 * box, and the small mode enlarges the type past the layout metrics, so
 * every view change re-clips the full name (`data-full`) to the box
 * (`data-w`) with the live char width — more letters as the zoom gives it
 * room. Only the text node after `<title>` is replaced, so the tooltip
 * keeps the full name and the member count.
 */
function refitTitles(figure: HTMLElement, svg: SVGSVGElement): void {
  const vb = viewBoxOf(svg);
  const layoutW = Number(svg.getAttribute("width"));
  if (vb === null || vb.w <= 0 || !(layoutW > 0)) {
    return;
  }
  const small = figure.classList.contains("is-labels-small");
  for (const title of svg.querySelectorAll("text.group-title[data-full]")) {
    const full = title.getAttribute("data-full") ?? "";
    const w = Number(title.getAttribute("data-w"));
    if (full === "" || !(w > 0)) {
      continue;
    }
    // The computed size is the live one: the small-mode minimum from the
    // figure's own variable, else the plate's title size. The variable
    // fallback also covers DOMs without a cascade (happy-dom tests).
    let fontPx = Number.parseFloat(getComputedStyle(title).fontSize);
    if (!(fontPx > 0)) {
      fontPx = Number.parseFloat(figure.style.getPropertyValue("--plate-label-min-vb"));
    }
    if (!(fontPx > 0)) {
      continue;
    }
    // A computed `px` on SVG text is already a viewBox unit, so the live
    // char width is the font size times the advance: small mode drops the
    // title's letter spacing, normal keeps `.14em`.
    const ch = fontPx * (small ? 0.6 : 0.74);
    if (!(ch > 0)) {
      continue;
    }
    const shown = clipForChar(full, w, ch);
    for (const node of [...title.childNodes]) {
      if (node.nodeType === 3) {
        title.removeChild(node);
      }
    }
    title.append(title.ownerDocument.createTextNode(shown));
  }
}

/** The zoom that draws the smallest plate labels at `minLabelPx` screen pixels. */
export function minZoomForLabels(pxPerUnit: number, minLabelPx: number): number {
  return minLabelPx / (PLATE_LABEL_PX * pxPerUnit);
}

/**
 * Turn one figure into a pan-and-zoom viewport. Idempotent per figure;
 * figures without a sized svg answer null and keep scrolling.
 */
export function mountPlateViewer(
  figure: HTMLElement,
  labels: PlateLabels,
  options: { minLabelPx?: number } = {},
): PlateViewer | null {
  if (figure.dataset["plateLive"] === "true") {
    return null;
  }
  const initial = figure.querySelector("svg.plate-svg") as SVGSVGElement | null;
  if (initial === null) {
    return null;
  }
  const content = contentOf(initial);
  if (content === null) {
    return null;
  }

  const state: State = {
    figure,
    svg: initial,
    content,
    view: { x: 0, y: 0, z: 1 },
    fit: 1,
    minLabelPx: options.minLabelPx,
    userMoved: false,
    pointers: new Map(),
    pinchPrev: null,
    pan: null,
  };

  figure.dataset["plateLive"] = "true";
  figure.classList.add("is-live");
  initial.style.width = `${content.w}px`;
  initial.style.height = `${content.h}px`;
  focusable(initial);
  figure.style.setProperty("--plate-ratio", `${content.w} / ${content.h}`);
  fit(state);

  const cleanups: Array<() => void> = [];
  const on = <T extends EventTarget>(
    target: T,
    type: string,
    handler: EventListener,
    options?: AddEventListenerOptions,
  ): void => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };

  // The overlaid controls: zoom out, zoom in, Fit.
  const bar = document.createElement("div");
  bar.className = "plate-controls";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", labels.fitLabel);
  const aroundCentre = (factor: number): void => {
    const viewport = viewportOf(state.figure);
    state.view = zoomAround(
      state.view, state.fit, factor, viewport.w / 2, viewport.h / 2, state.content, viewport,
    );
    state.userMoved = true;
    apply(state);
  };
  bar.append(
    control(labels.zoomOut, "−", () => aroundCentre(1 / ZOOM_STEP)),
    control(labels.zoomIn, "+", () => aroundCentre(ZOOM_STEP)),
    control(labels.fitLabel, labels.fit, () => fit(state)),
  );
  figure.append(bar);

  const toLocal = (clientX: number, clientY: number): { px: number; py: number } => {
    const rect = figure.getBoundingClientRect();
    return { px: clientX - rect.left - figure.clientLeft, py: clientY - rect.top - figure.clientTop };
  };

  on(figure, "pointerdown", (raw) => {
    const event = raw as PointerEvent;
    if (event.button !== 0 || (event.target as Element | null)?.closest?.(".plate-controls") !== null) {
      return;
    }
    state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (state.pointers.size === 2) {
      state.pan = null;
      state.pinchPrev = null;
      return;
    }
    if (state.pointers.size > 2 || state.pinchPrev !== null) {
      return;
    }
    state.pan = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      viewX: state.view.x,
      viewY: state.view.y,
    };
    try {
      figure.setPointerCapture(event.pointerId);
    } catch {
      // The capture is a convenience; the drag still tracks without it.
    }
  });

  on(figure, "pointermove", (raw) => {
    const event = raw as PointerEvent;
    if (!state.pointers.has(event.pointerId)) {
      return;
    }
    state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const viewport = viewportOf(figure);
    if (state.pointers.size === 2) {
      const [a, b] = [...state.pointers.values()];
      if (a === undefined || b === undefined) {
        return;
      }
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = toLocal((a.x + b.x) / 2, (a.y + b.y) / 2);
      if (state.pinchPrev !== null && state.pinchPrev > 0 && dist > 0) {
        state.view = zoomAround(
          state.view, state.fit, dist / state.pinchPrev, mid.px, mid.py, state.content, viewport,
        );
        state.userMoved = true;
        apply(state);
      }
      state.pinchPrev = dist;
      return;
    }
    const pan = state.pan;
    if (pan === null || pan.id !== event.pointerId) {
      return;
    }
    state.view = panBy(
      { ...state.view, x: pan.viewX, y: pan.viewY },
      event.clientX - pan.startX,
      event.clientY - pan.startY,
      state.content,
      viewport,
    );
    state.userMoved = true;
    apply(state);
  });

  const endPointer = (raw: Event): void => {
    const event = raw as PointerEvent;
    state.pointers.delete(event.pointerId);
    if (state.pointers.size < 2) {
      state.pinchPrev = null;
    }
    if (state.pan?.id === event.pointerId) {
      state.pan = null;
    }
    try {
      figure.releasePointerCapture(event.pointerId);
    } catch {
      // The capture may already be gone; nothing depends on it.
    }
  };
  on(figure, "pointerup", endPointer);
  on(figure, "pointercancel", endPointer);

  // Ctrl/⌘ + wheel (and the trackpad pinch, which arrives the same way)
  // zooms around the pointer; a plain wheel is the page's own scroll and
  // passes through untouched.
  on(
    figure,
    "wheel",
    (raw) => {
      const wheel = raw as WheelEvent;
      if (!wheel.ctrlKey && !wheel.metaKey) {
        return;
      }
      wheel.preventDefault();
      const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? 800 : 1;
      const { px, py } = toLocal(wheel.clientX, wheel.clientY);
      const viewport = viewportOf(figure);
      state.view = zoomAround(
        state.view, state.fit, Math.exp(-wheel.deltaY * unit * 0.01), px, py, state.content, viewport,
      );
      state.userMoved = true;
      apply(state);
    },
    { passive: false },
  );

  on(figure, "keydown", (raw) => {
    const event = raw as KeyboardEvent;
    // A modified key belongs to the browser (Ctrl/⌘ + `+` zooms the page);
    // the viewport only answers bare keys.
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const viewport = viewportOf(figure);
    const centre = { px: viewport.w / 2, py: viewport.h / 2 };
    switch (event.key) {
      case "+":
      case "=":
        state.view = zoomAround(state.view, state.fit, ZOOM_STEP, centre.px, centre.py, state.content, viewport);
        state.userMoved = true;
        apply(state);
        event.preventDefault();
        break;
      case "-":
      case "_":
        state.view = zoomAround(state.view, state.fit, 1 / ZOOM_STEP, centre.px, centre.py, state.content, viewport);
        state.userMoved = true;
        apply(state);
        event.preventDefault();
        break;
      case "0":
        fit(state);
        event.preventDefault();
        break;
      case "ArrowLeft":
        state.view = panBy(state.view, PAN_STEP, 0, state.content, viewport);
        state.userMoved = true;
        apply(state);
        event.preventDefault();
        break;
      case "ArrowRight":
        state.view = panBy(state.view, -PAN_STEP, 0, state.content, viewport);
        state.userMoved = true;
        apply(state);
        event.preventDefault();
        break;
      case "ArrowUp":
        state.view = panBy(state.view, 0, PAN_STEP, state.content, viewport);
        state.userMoved = true;
        apply(state);
        event.preventDefault();
        break;
      case "ArrowDown":
        state.view = panBy(state.view, 0, -PAN_STEP, state.content, viewport);
        state.userMoved = true;
        apply(state);
        event.preventDefault();
        break;
      default:
        break;
    }
  });

  // A resize refits only while the person has not moved the drawing.
  // A moved view keeps its zoom, re-clamped to the new fit's range so it
  // cannot strand outside 0.25×–4× of the fit scale.
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(() => {
      fitOnResize(state);
    });
    observer.observe(figure);
  }
  if (typeof window !== "undefined") {
    on(window, "resize", () => {
      fitOnResize(state);
    });
  }

  return {
    replaceSvg(html: string): void {
      const holder = figure.ownerDocument.createElement("div");
      holder.innerHTML = html;
      const next = holder.querySelector("svg.plate-svg") as SVGSVGElement | null;
      if (next === null) {
        return;
      }
      const size = contentOf(next);
      if (size === null) {
        return;
      }
      const same = size.w === state.content.w && size.h === state.content.h;
      next.style.width = `${size.w}px`;
      next.style.height = `${size.h}px`;
      focusable(next);
      figure.style.setProperty("--plate-ratio", `${size.w} / ${size.h}`);
      state.svg.replaceWith(next);
      state.svg = next;
      if (same) {
        apply(state);
      } else {
        state.content = size;
        fit(state);
      }
    },
    dispose(): void {
      for (const cleanup of cleanups) {
        cleanup();
      }
      cleanups.length = 0;
      observer?.disconnect();
      observer = null;
      bar.remove();
      delete figure.dataset["plateLive"];
      figure.classList.remove("is-live", "is-labels-small");
      figure.style.removeProperty("--plate-ratio");
      figure.style.removeProperty("--plate-label-min-vb");
    },
  };
}
