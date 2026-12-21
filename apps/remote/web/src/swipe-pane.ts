// SPDX-License-Identifier: Apache-2.0
// The swipe gesture between the session pane and the graphs pane: a
// horizontal swipe (min 60 px, max 500 ms, mostly horizontal) reports its
// direction, and the once-only onboarding flag remembers that the user
// has seen the gesture. Vertical scrolling inside the terminal never
// triggers a pane switch: starts inside the terminal or a field are
// ignored.

/** A swipe must travel at least this far horizontally to switch panes. */
export const SWIPE_MIN = 60;
/** A swipe must finish within this long after starting to switch panes. */
export const SWIPE_MAX_MS = 500;
/** localStorage flag: the onboarding animation showed or a swipe landed. */
export const ONBOARD_KEY = "canopy.swipe.onboarded";

/** A swipe must be this much wider than tall: vertical scrolls never move panes. */
const HORIZONTAL_RATIO = 1.5;

/** Starts here never begin a pane swipe: the terminal, fields, or an opt-out. */
const EXCLUDED = ".xterm,.terminal,textarea,input,[data-noswipe]";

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

export type SwipeDirection = "left" | "right";

interface TouchPoint {
  clientX: number;
  clientY: number;
}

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

function startExcluded(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest(EXCLUDED) !== null;
}

/**
 * Report horizontal swipes on `el` through `onSwipe`: left when the
 * finger travelled left (|dx| >= 60 px in at most 500 ms, wider than
 * 1.5x the vertical drift), right mirrored. Touch events carry the
 * gesture; pointer events cover the mouse and the tests. Returns the
 * disposer that removes every listener it added.
 */
export function attachSwipe(el: HTMLElement, onSwipe: (direction: SwipeDirection) => void): () => void {
  let startX = 0;
  let startY = 0;
  let startAt = 0;
  let tracking = false;
  let lastTouchAt = 0;

  const begin = (point: TouchPoint, target: EventTarget | null, touch: boolean): void => {
    if (startExcluded(target)) {
      tracking = false;
      return;
    }
    startX = point.clientX;
    startY = point.clientY;
    startAt = Date.now();
    tracking = true;
    if (touch) {
      lastTouchAt = startAt;
    }
  };

  const end = (point: TouchPoint, touch: boolean): void => {
    if (!tracking) {
      return;
    }
    tracking = false;
    if (touch) {
      lastTouchAt = Date.now();
    } else if (Date.now() - lastTouchAt < 1000) {
      // The pointer echo of a touch already handled: never swipe twice.
      return;
    }
    const dx = point.clientX - startX;
    const dy = point.clientY - startY;
    const dt = Date.now() - startAt;
    if (Math.abs(dx) < SWIPE_MIN || dt > SWIPE_MAX_MS) {
      return;
    }
    if (Math.abs(dx) <= Math.abs(dy) * HORIZONTAL_RATIO) {
      return;
    }
    onSwipe(dx < 0 ? "left" : "right");
  };

  const onTouchStart = (event: Event): void => {
    const point = pointOf(event);
    if (!point) {
      return;
    }
    begin(point, event.target, true);
  };
  const onTouchEnd = (event: Event): void => {
    const point = pointOf(event);
    if (!point) {
      tracking = false;
      return;
    }
    end(point, true);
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
  const onPointerUp = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "touch") {
      return;
    }
    const point = pointOf(event);
    if (!point) {
      tracking = false;
      return;
    }
    end(point, false);
  };
  const onTouchCancel = (): void => {
    tracking = false;
  };

  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchend", onTouchEnd, { passive: true });
  el.addEventListener("touchcancel", onTouchCancel, { passive: true });
  el.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointerup", onPointerUp);
  return () => {
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchend", onTouchEnd);
    el.removeEventListener("touchcancel", onTouchCancel);
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointerup", onPointerUp);
  };
}
