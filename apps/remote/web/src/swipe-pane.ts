// SPDX-License-Identifier: Apache-2.0
// The swipe gesture between the panes of a session and of the home: a
// clearly horizontal swipe (min 60 px, max 500 ms, wider than 1.5x the
// vertical drift) reports its direction, and the once-only onboarding
// flag remembers that the user has seen the gesture. The pane follows
// the finger past an 8 px lock and springs back when the swipe is
// abandoned. Swipes may start on the terminal; vertical scrolls, text
// selection and sideways pans of a wide or zoomed terminal win over
// the swipe instead.

/** A swipe must travel at least this far horizontally to switch panes. */
export const SWIPE_MIN = 60;
/** A swipe must finish within this long after starting to switch panes. */
export const SWIPE_MAX_MS = 500;
/** localStorage flag: the onboarding animation showed or a swipe landed. */
export const ONBOARD_KEY = "canopy.swipe.onboarded";
/** The px of travel that locks a gesture's direction: below it undecided. */
export const LOCK_PX = 8;

/** A swipe must be this much wider than tall: vertical scrolls never move panes. */
const HORIZONTAL_RATIO = 1.5;

/** Starts here never begin a pane swipe: fields or an opt-out. */
const ALWAYS_EXCLUDED = 'textarea,input,select,[contenteditable="true"],[data-noswipe]';
/** The terminal: touch swipes may start here, mouse selection never does. */
const TERM_EXCLUDED = ".xterm,.terminal";

/** True once the user completed a swipe or skipped the onboarding. */
export function isOnboarded(storage?: Storage): boolean {
  try {
    const store = storage ?? globalThis.localStorage;
    return store.getItem(ONBOARD_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remember the onboarding as done; a broken store stays silent. */
export function setOnboarded(storage?: Storage): void {
  try {
    const store = storage ?? globalThis.localStorage;
    store.setItem(ONBOARD_KEY, "1");
  } catch {
    // A denied store (private mode, corrupt quota) never blocks the UI.
  }
}

/** Forget the onboarding so the tutorial shows again on the next session open. */
export function resetOnboarding(storage?: Storage): void {
  try {
    const store = storage ?? globalThis.localStorage;
    store.removeItem(ONBOARD_KEY);
  } catch {
    // A denied store leaves the flag as it is: nothing else breaks.
  }
}

export type SwipeDirection = "left" | "right";

/** The session's panes in swipe order, left to right. */
const SESSION_PANE_ORDER = ["session", "graphs", "files"];

export interface AttachSwipeOptions {
  /** The terminal's drag selection: a swipe never steals a selection. */
  hasSelection?: () => boolean;
  /**
   * The panes in swipe order, left to right, as their `data-pane` names.
   * Defaults to the session's Session, Graphs, Files.
   */
  panes?: () => string[];
  /**
   * A drag that returns to the pane it started on has settled: the drag
   * visuals are cleared first. A committed swipe does not call it (the
   * owner's pane change settles instead).
   */
  onReturn?: () => void;
}

interface TouchPoint {
  clientX: number;
  clientY: number;
}

type SwipeState = "idle" | "undecided" | "dragging" | "blocked";

function pointOf(event: Event): TouchPoint | null {
  const anyEvent = event as unknown as {
    changedTouches?: ArrayLike<TouchPoint>;
    touches?: ArrayLike<TouchPoint>;
    clientX?: number;
    clientY?: number;
  };
  const touch = anyEvent.changedTouches?.[0] ?? anyEvent.touches?.[0];
  if (touch) {
    return { clientX: touch.clientX, clientY: touch.clientY };
  }
  if (typeof anyEvent.clientX === "number" && typeof anyEvent.clientY === "number") {
    return { clientX: anyEvent.clientX, clientY: anyEvent.clientY };
  }
  return null;
}

function touchCountOf(event: Event): number | null {
  const touches = (event as unknown as { touches?: ArrayLike<unknown> }).touches;
  return touches ? touches.length : null;
}

function startExcluded(target: EventTarget | null, touch: boolean): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.closest(ALWAYS_EXCLUDED) !== null) {
    return true;
  }
  // The terminal's own drag selection stays with the mouse; a finger may
  // still swipe from over the terminal.
  return !touch && target.closest(TERM_EXCLUDED) !== null;
}

/** True while the page (or the terminal, via `extra`) holds a selection. */
function hasSelectionNow(extra?: () => boolean): boolean {
  if (extra?.() === true) {
    return true;
  }
  const selection = typeof document !== "undefined" ? document.getSelection?.() : null;
  return !!selection && !selection.isCollapsed;
}

/** True while the page is pinch-zoomed: a swipe never fights the zoom. */
function isZoomed(): boolean {
  const scale = (globalThis as unknown as { visualViewport?: { scale?: number } }).visualViewport
    ?.scale;
  return (typeof scale === "number" ? scale : 1) > 1.01;
}

/**
 * True while an ancestor up to `el` can still pan sideways in the swipe's
 * direction: a wide or zoomed terminal keeps its own pan. Walks from the
 * touch target up so a nested scroller wins before the panes do.
 */
function canPanX(target: EventTarget | null, el: HTMLElement, dx: number): boolean {
  let node: Element | null = target instanceof Element ? target : null;
  while (node) {
    if (node instanceof HTMLElement) {
      const overflow = node.style.overflowX || getComputedStyle(node).overflowX || "";
      if (overflow === "auto" || overflow === "scroll") {
        const room = node.scrollWidth - node.clientWidth;
        if (room > 1) {
          if (dx < 0 ? node.scrollLeft < room - 1 : node.scrollLeft > 1) {
            return true;
          }
        }
      }
    }
    if (node === el) {
      break;
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Report horizontal swipes on `el` through `onSwipe`: left when the
 * finger travelled left (|dx| >= 60 px in at most 500 ms, wider than
 * 1.5x the vertical drift), right mirrored. Touch events carry the
 * gesture (capture, so the terminal's own capture stopPropagation never
 * hides the start); pointer events cover the mouse and the tests. Past
 * the 8 px lock the panes follow the finger and spring back when the
 * swipe is abandoned. Returns the disposer that removes every listener
 * it added and clears any drag it left behind.
 */
export function attachSwipe(
  el: HTMLElement,
  onSwipe: (direction: SwipeDirection) => void,
  options?: AttachSwipeOptions,
): () => void {
  let state: SwipeState = "idle";
  let startX = 0;
  let startY = 0;
  let startAt = 0;
  let startTarget: EventTarget | null = null;
  let lastTouchAt = 0;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const paneEls = (): HTMLElement[] =>
    [...el.querySelectorAll<HTMLElement>(".swipe-pane")];

  const paneWidth = (): number => el.clientWidth || el.getBoundingClientRect().width || 0;

  const currentPane = (): string | null => el.getAttribute("data-pane");

  /** The panes in swipe order, left to right. */
  const paneOrder = (): string[] => options?.panes?.() ?? SESSION_PANE_ORDER;

  const paneIndex = (): number => paneOrder().indexOf(currentPane() ?? "");

  /** The resting offset: the first pane at 0, the next at -w, then -2w. */
  const baseFor = (width: number): number => {
    const at = paneIndex();
    return at < 0 ? 0 : -at * width;
  };

  /** The drag never travels more than one pane width: swipes move between neighbours. */
  const clampDx = (dx: number, width: number): number => {
    const at = paneIndex();
    if (at < 0) {
      return dx;
    }
    const min = at === paneOrder().length - 1 ? 0 : -width;
    const max = at === 0 ? 0 : width;
    return Math.min(max, Math.max(min, dx));
  };

  /** Swiping past the outer edge never commits: first goes left, last right. */
  const dirOk = (dx: number): boolean => {
    const at = paneIndex();
    if (at < 0) {
      return dx !== 0;
    }
    if (at === 0) {
      return dx < 0;
    }
    if (at === paneOrder().length - 1) {
      return dx > 0;
    }
    return dx !== 0;
  };

  const blockedByGuards = (dx: number, target: EventTarget | null): boolean =>
    hasSelectionNow(options?.hasSelection) || isZoomed() || canPanX(target, el, dx);

  const clearSettleTimer = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const clearDragVisuals = (): void => {
    clearSettleTimer();
    if ("swiping" in el.dataset) {
      delete el.dataset.swiping;
    }
    for (const pane of paneEls()) {
      pane.style.transition = "";
      pane.style.transform = "";
    }
  };

  const paintDrag = (dx: number): void => {
    const width = paneWidth();
    const offset = baseFor(width) + clampDx(dx, width);
    for (const pane of paneEls()) {
      pane.style.transition = "none";
      pane.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
  };

  /** The swipe is abandoned: spring the panes back, then clear. */
  const abandonDrag = (): void => {
    const reduce =
      typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      clearDragVisuals();
      options?.onReturn?.();
      return;
    }
    const offset = baseFor(paneWidth());
    const panes = paneEls();
    for (const pane of panes) {
      pane.style.transition = "transform 180ms ease-out";
      pane.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
    let done = false;
    const finish = (): void => {
      if (done) {
        return;
      }
      done = true;
      const first = panes[0];
      if (first) {
        first.removeEventListener("transitionend", finish);
      }
      clearDragVisuals();
      options?.onReturn?.();
    };
    panes[0]?.addEventListener("transitionend", finish);
    clearSettleTimer();
    settleTimer = setTimeout(finish, 220);
  };

  const cancelSwipe = (): void => {
    if (state === "dragging") {
      abandonDrag();
    }
    state = "idle";
  };

  const begin = (point: TouchPoint, target: EventTarget | null, touch: boolean): void => {
    if (startExcluded(target, touch)) {
      state = "idle";
      return;
    }
    clearDragVisuals();
    startX = point.clientX;
    startY = point.clientY;
    startAt = Date.now();
    startTarget = target;
    state = "undecided";
    if (touch) {
      lastTouchAt = startAt;
    }
  };

  const move = (point: TouchPoint, target: EventTarget | null): void => {
    if (state !== "undecided" && state !== "dragging") {
      return;
    }
    const dx = point.clientX - startX;
    const dy = point.clientY - startY;
    if (state === "undecided") {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < LOCK_PX) {
        return;
      }
      // The lock decides once: vertical-first, a selection, a zoom or a
      // sideways pan belongs to someone else, never the panes.
      if (Math.abs(dx) <= Math.abs(dy) * HORIZONTAL_RATIO || blockedByGuards(dx, target)) {
        state = "blocked";
        return;
      }
      state = "dragging";
      el.dataset.swiping = "";
      paintDrag(dx);
      return;
    }
    // A guard that appears mid-drag (a selection growing under the
    // finger, a pan reaching room) hands the gesture back.
    if (blockedByGuards(dx, target)) {
      state = "blocked";
      abandonDrag();
      return;
    }
    paintDrag(dx);
  };

  const commit = (direction: SwipeDirection): void => {
    clearDragVisuals();
    onSwipe(direction);
  };

  const end = (point: TouchPoint, target: EventTarget | null, touch: boolean): void => {
    if (state !== "undecided" && state !== "dragging") {
      state = "idle";
      return;
    }
    const wasDragging = state === "dragging";
    state = "idle";
    if (touch) {
      lastTouchAt = Date.now();
    } else if (Date.now() - lastTouchAt < 1000) {
      // The pointer echo of a touch already handled: never swipe twice.
      if (wasDragging) {
        abandonDrag();
      }
      return;
    }
    const dx = point.clientX - startX;
    const dy = point.clientY - startY;
    const dt = Date.now() - startAt;
    const anchor = startTarget ?? target;
    if (
      Math.abs(dx) >= SWIPE_MIN &&
      dt <= SWIPE_MAX_MS &&
      Math.abs(dx) > Math.abs(dy) * HORIZONTAL_RATIO &&
      dirOk(dx) &&
      !blockedByGuards(dx, anchor)
    ) {
      commit(dx < 0 ? "left" : "right");
      return;
    }
    if (wasDragging) {
      abandonDrag();
    } else {
      clearDragVisuals();
    }
  };

  const onTouchStart = (event: Event): void => {
    if ((touchCountOf(event) ?? 1) > 1) {
      cancelSwipe();
      return;
    }
    const point = pointOf(event);
    if (!point) {
      return;
    }
    begin(point, event.target, true);
  };
  const onTouchMove = (event: Event): void => {
    if ((touchCountOf(event) ?? 1) > 1) {
      cancelSwipe();
      return;
    }
    const point = pointOf(event);
    if (!point) {
      return;
    }
    move(point, event.target);
  };
  const onTouchEnd = (event: Event): void => {
    const point = pointOf(event);
    if (!point) {
      cancelSwipe();
      return;
    }
    end(point, event.target, true);
  };
  const onTouchCancel = (): void => {
    cancelSwipe();
  };
  const onPointerDown = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "touch") {
      return;
    }
    const point = pointOf(event);
    if (!point) {
      return;
    }
    begin(point, event.target, false);
  };
  const onPointerMove = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "touch") {
      return;
    }
    const point = pointOf(event);
    if (!point) {
      return;
    }
    move(point, event.target);
  };
  const onPointerUp = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "touch") {
      return;
    }
    const point = pointOf(event);
    if (!point) {
      cancelSwipe();
      return;
    }
    end(point, event.target, false);
  };
  const onPointerCancel = (event: Event): void => {
    // A touch pointercancel (the browser claiming the scroll) never ends
    // the touch gesture: the touch sequence still reports its own end.
    if ((event as PointerEvent).pointerType === "touch") {
      return;
    }
    cancelSwipe();
  };

  el.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  el.addEventListener("touchmove", onTouchMove, { capture: true, passive: true });
  el.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
  el.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: true });
  el.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointermove", onPointerMove);
  el.addEventListener("pointerup", onPointerUp);
  el.addEventListener("pointercancel", onPointerCancel);
  return () => {
    el.removeEventListener("touchstart", onTouchStart, { capture: true });
    el.removeEventListener("touchmove", onTouchMove, { capture: true });
    el.removeEventListener("touchend", onTouchEnd, { capture: true });
    el.removeEventListener("touchcancel", onTouchCancel, { capture: true });
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerup", onPointerUp);
    el.removeEventListener("pointercancel", onPointerCancel);
    clearDragVisuals();
    state = "idle";
  };
}
