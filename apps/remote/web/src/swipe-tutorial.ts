// SPDX-License-Identifier: Apache-2.0
// The swipe tutorial: the first-run layer over the session view that
// teaches the swipe to graphs. It darkens the whole screen and sweeps a
// drawn hand from right to left, with the graphs pane's edge following
// the finger and going back, until the user dismisses it. A tap closes
// it, a leftward swipe closes it and opens the graphs pane, and Escape
// closes it. Inline SVG only: no image download. The motion lives in
// swipe-tutorial.css and stops under reduced motion.

import "./swipe-tutorial.css";
import { SWIPE_MIN } from "./swipe-pane.js";

/** The element id of the layer, one per open session view. */
export const SWIPE_TUTORIAL_ID = "swipe-tutorial";

/** The gesture's one line of text. */
export const SWIPE_TUTORIAL_TEXT = "Swipe left to open graphs";

/** True on a touch screen: the coarse pointer is the only place the swipe is taught. */
export function isTouchScreen(): boolean {
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

/** A hand drawn as a line, pointing its index finger left; stroke takes the accent. */
const HAND_SVG =
  `<svg class="swipe-tutorial-hand" viewBox="0 0 64 64" aria-hidden="true" focusable="false">` +
  `<path d="M22 34V10a3 3 0 0 1 6 0v20"/>` +
  `<path d="M28 30V16a3 3 0 0 1 6 0v14"/>` +
  `<path d="M34 30V20a3 3 0 0 1 6 0v14"/>` +
  `<path d="M40 34V26a3 3 0 0 1 6 0v12c0 10-6 18-14 18h-4c-8 0-12-6-14-12l-4-10a3 3 0 0 1 5-3l4 5"/>` +
  `</svg>`;

/** A leftward arrow drawn as a line: the direction of the gesture. */
const ARROW_SVG =
  `<svg class="swipe-tutorial-arrow" viewBox="0 0 48 16" aria-hidden="true" focusable="false">` +
  `<path d="M44 8H4M12 2L4 8l8 6"/>` +
  `</svg>`;

/** The layer's markup: the sweep stage, the arrow and the one line of text. */
export function renderTutorial(): string {
  return (
    `<div class="swipe-tutorial" id="${SWIPE_TUTORIAL_ID}" role="dialog" aria-modal="true" ` +
    `aria-label="Swipe to graphs" tabindex="-1">` +
    `<div class="swipe-tutorial-stage" aria-hidden="true">` +
    `<span class="swipe-tutorial-edge"></span>` +
    HAND_SVG +
    `</div>` +
    ARROW_SVG +
    `<p class="swipe-tutorial-text">${SWIPE_TUTORIAL_TEXT}</p>` +
    `</div>`
  );
}

export interface TutorialHandlers {
  /** A leftward swipe of at least SWIPE_MIN px: open the graphs pane. */
  onSwipe: () => void;
  /** A tap anywhere, or Escape: close the layer. */
  onDismiss: () => void;
}

/** Start point of the finger, or null while no gesture is in progress. */
interface Gesture {
  x: number;
}

/**
 * Holds the guide's band inside the terminal area: from the top of the
 * session's terminal stage to its bottom, so the text and the sweep sit
 * above the icon row and the key bar. The layer itself still covers the
 * screen. With no terminal stage the guide keeps the whole screen.
 */
function fitGuideToTerminal(stage: HTMLElement, layer: HTMLElement): void {
  const box = stage.getBoundingClientRect();
  layer.style.setProperty("--guide-top", `${Math.max(0, box.top)}px`);
  layer.style.setProperty("--guide-bottom", `${Math.max(0, window.innerHeight - box.bottom)}px`);
}

/**
 * Keeps the guide on the terminal stage while it is up: a rotation, the
 * keyboard or a banner above the session all move or resize the stage.
 * The session body is mounted after the guide, so the stage is looked up on
 * the next frame. Returns the disposer.
 */
function trackTerminal(root: HTMLElement, layer: HTMLElement): () => void {
  if (typeof requestAnimationFrame !== "function") {
    return () => {};
  }
  let stage: HTMLElement | null = null;
  const fit = (): void => {
    if (stage) {
      fitGuideToTerminal(stage, layer);
    }
  };
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
  const frame = requestAnimationFrame(() => {
    stage = root.querySelector<HTMLElement>(".term-stage");
    if (stage) {
      observer?.observe(stage);
      fit();
    }
  });
  window.addEventListener("resize", fit);
  return () => {
    cancelAnimationFrame(frame);
    observer?.disconnect();
    window.removeEventListener("resize", fit);
  };
}

/**
 * Paint the layer into `root`, focus it and wire the gesture and Escape.
 * Returns the disposer that removes the listeners and the layer. The
 * layer never blocks the keyboard: Escape closes it, and it takes focus
 * so a screen reader announces the dialog.
 */
export function mountTutorial(root: HTMLElement, handlers: TutorialHandlers): () => void {
  root.insertAdjacentHTML("beforeend", renderTutorial());
  const layer = root.querySelector<HTMLElement>(`#${SWIPE_TUTORIAL_ID}`);
  if (!layer) {
    throw new Error("swipe tutorial failed to mount");
  }
  layer.focus();
  const untrack = trackTerminal(root, layer);

  let gesture: Gesture | null = null;

  const onPointerDown = (event: PointerEvent): void => {
    gesture = { x: event.clientX };
  };

  const onPointerUp = (event: PointerEvent): void => {
    const started = gesture;
    gesture = null;
    const dx = started === null ? 0 : event.clientX - started.x;
    if (dx <= -SWIPE_MIN) {
      handlers.onSwipe();
      return;
    }
    handlers.onDismiss();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      handlers.onDismiss();
    }
  };

  layer.addEventListener("pointerdown", onPointerDown);
  layer.addEventListener("pointerup", onPointerUp);
  document.addEventListener("keydown", onKeyDown);

  return () => {
    layer.removeEventListener("pointerdown", onPointerDown);
    layer.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("keydown", onKeyDown);
    untrack();
    layer.remove();
  };
}
