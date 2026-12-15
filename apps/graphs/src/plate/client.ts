// SPDX-License-Identifier: Apache-2.0
/**
 * The plate viewport's client: pan and zoom over the catalogue page's
 * horizontal plate, mounted on the server-rendered svg.
 *
 * The figure ships complete without scripting — the plate in a scrolling
 * viewport — and this bundle only adds the stage behaviour, through the
 * shared `mountPlateViewer` in `packages/plate/viewport.ts`. The script
 * self-mounts, so the page carries no inline bootstrap; without it the
 * viewport keeps its `overflow: auto` fallback at scale 1.
 *
 * The graph page also carries an error-edges toggle: the figure embeds
 * its document (`script[data-plate-doc]`), so checking the box re-renders
 * with `errorEdges: true` without a reload. The choice is remembered in
 * `localStorage`.
 *
 * Bundled by `npm run build:look` into /look/plate.js (an IIFE like
 * icons.js), because the catalogue has no module build of its own.
 */
import { renderPlate, type PlateRenderOptions } from "../../../../packages/plate/render.js";
import type { GraphDocument } from "../../../../packages/plate/document.js";
import { mulberry32 } from "../../../../packages/plate/walk.js";
import { mountPlateViewer, type PlateLabels, type PlateViewer } from "../../../../packages/plate/viewport.js";
import { PLATE_FIT, PLATE_FIT_LABEL, PLATE_ZOOM_IN, PLATE_ZOOM_OUT } from "../pages/copy.js";

/** The figures that become viewports: the document pages' own plates. */
const SELECTOR = "figure.plate[data-plate]";

/** The `localStorage` key remembering the error-edges choice. */
const STORAGE_KEY = "canopy.plate.errorEdges";

/** The catalogue's words for the three overlaid controls. */
const LABELS: PlateLabels = {
  zoomOut: PLATE_ZOOM_OUT,
  zoomIn: PLATE_ZOOM_IN,
  fit: PLATE_FIT,
  fitLabel: PLATE_FIT_LABEL,
};

/** Read the remembered error-edges choice; false without storage. */
function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/** Remember the error-edges choice; a guarded store never throws. */
function writeStored(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, value ? "true" : "false");
  } catch {
    /* a guarded store never throws */
  }
}

/** One mounted figure and the viewer holding its drawing, if it has one. */
interface Mounted {
  figure: HTMLElement;
  viewer: PlateViewer | null;
}

/** The embedded document behind a figure, with its seeds, or null. */
function docOf(figure: HTMLElement): { doc: GraphDocument; seed: number; marker: string } | null {
  const script = figure.querySelector("script[data-plate-doc]");
  if (!(script instanceof HTMLElement)) {
    return null;
  }
  const seed = Number(script.dataset["seed"]);
  const marker = script.dataset["marker"];
  if (!Number.isFinite(seed) || typeof marker !== "string" || marker === "") {
    return null;
  }
  try {
    const doc = JSON.parse(script.textContent ?? "") as GraphDocument;
    return { doc, seed, marker };
  } catch {
    return null;
  }
}

/** Re-render one figure's drawing with the toggle's choice. */
function repaint(mounted: Mounted, show: boolean): void {
  const found = docOf(mounted.figure);
  if (found === null) {
    return;
  }
  const options: PlateRenderOptions = { errorEdges: show };
  const svg = renderPlate(found.doc, undefined, mulberry32(found.seed), found.marker, options);
  if (svg === "") {
    return;
  }
  if (mounted.viewer !== null) {
    mounted.viewer.replaceSvg(svg);
    return;
  }
  const holder = mounted.figure.ownerDocument.createElement("div");
  holder.innerHTML = svg;
  const next = holder.querySelector("svg.plate-svg");
  const current = mounted.figure.querySelector("svg.plate-svg");
  if (next !== null && current !== null) {
    current.replaceWith(next);
  }
}

/**
 * Wire the error-edges toggle to every mounted figure carrying an
 * embedded document. Idempotent per toggle through `dataset.plateWired`.
 */
function wireToggle(doc: Document, mounted: Mounted[]): void {
  const toggle = doc.querySelector("#plate-error-edges");
  if (!(toggle instanceof HTMLInputElement)) {
    return;
  }
  if (toggle.dataset["plateWired"] === "true") {
    return;
  }
  toggle.dataset["plateWired"] = "true";
  const show = readStored();
  toggle.checked = show;
  if (show) {
    for (const entry of mounted) {
      repaint(entry, true);
    }
  }
  toggle.addEventListener("change", () => {
    writeStored(toggle.checked);
    for (const entry of mounted) {
      repaint(entry, toggle.checked);
    }
  });
}

/**
 * Turn every document plate of a document into a pan-and-zoom viewport.
 * Idempotent per figure; figures without a sized svg keep scrolling.
 */
export function mountPlateViewers(doc: Document = document): void {
  const mounted: Mounted[] = [];
  for (const figure of doc.querySelectorAll(SELECTOR)) {
    if (figure instanceof HTMLElement) {
      mounted.push({ figure, viewer: mountPlateViewer(figure, LABELS) });
    }
  }
  wireToggle(doc, mounted);
}

// Self-mounting: the page loads this bundle with `defer` and no inline
// bootstrap, so a reader without scripting still gets the full plate.
if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountPlateViewers(document));
  } else {
    mountPlateViewers(document);
  }
}
