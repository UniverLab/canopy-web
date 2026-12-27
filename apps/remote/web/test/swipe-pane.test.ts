// SPDX-License-Identifier: Apache-2.0
// The swipe gesture and its once-only flag: a 60 px horizontal swipe
// inside 500 ms reports its direction, anything shorter, slower or more
// vertical never does, and the onboarded flag survives reloads while a
// broken store stays silent. Touch swipes may start on the terminal (a
// mouse drag there stays a text selection); past an 8 px lock the panes
// follow the finger, and vertical scrolls, selections, zooms and
// sideways pans of a wide terminal win over the swipe.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachSwipe,
  isOnboarded,
  ONBOARD_KEY,
  resetOnboarding,
  setOnboarded,
  SWIPE_MAX_MS,
  SWIPE_MIN,
  type SwipeDirection,
} from "../src/swipe-pane.js";

function pointerDown(el: HTMLElement, x: number, y: number): void {
  const event = new Event("pointerdown", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = y;
  el.dispatchEvent(event);
}

function pointerUp(el: HTMLElement, x: number, y: number): void {
  const event = new Event("pointerup", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = y;
  el.dispatchEvent(event);
}

function touchDown(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchstart", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

function touchUp(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchend", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

describe("swipe thresholds", () => {
  let root: HTMLElement;
  let seen: SwipeDirection[];
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    document.body.appendChild(root);
    seen = [];
    dispose = attachSwipe(root, (direction) => seen.push(direction));
  });

  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("names the swipe constants the gesture keeps", () => {
    expect(SWIPE_MIN).toBe(60);
    expect(SWIPE_MAX_MS).toBe(500);
  });

  it("reports a left swipe past 60 px", () => {
    pointerDown(root, 200, 100);
    pointerUp(root, 120, 100);
    expect(seen).toEqual(["left"]);
  });

  it("reports a right swipe past 60 px", () => {
    pointerDown(root, 100, 100);
    pointerUp(root, 180, 100);
    expect(seen).toEqual(["right"]);
  });

  it("ignores a swipe short of 60 px", () => {
    pointerDown(root, 100, 100);
    pointerUp(root, 140, 100);
    expect(seen).toEqual([]);
  });

  it("ignores a swipe slower than 500 ms", () => {
    pointerDown(root, 200, 100);
    vi.advanceTimersByTime(600);
    pointerUp(root, 100, 100);
    expect(seen).toEqual([]);
  });

  it("accepts a swipe at the 500 ms edge", () => {
    pointerDown(root, 200, 100);
    vi.advanceTimersByTime(500);
    pointerUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("ignores a mostly vertical scroll", () => {
    pointerDown(root, 100, 200);
    pointerUp(root, 160, 60);
    expect(seen).toEqual([]);
  });

  it("accepts a diagonal swipe wider than 1.5x its drift", () => {
    pointerDown(root, 220, 100);
    pointerUp(root, 100, 140);
    expect(seen).toEqual(["left"]);
  });

  it("ignores swipes started in the terminal", () => {
    const term = document.createElement("div");
    term.className = "xterm";
    root.appendChild(term);
    pointerDown(term, 200, 100);
    pointerUp(term, 100, 100);
    expect(seen).toEqual([]);
  });

  it("ignores swipes started in a field", () => {
    const field = document.createElement("textarea");
    root.appendChild(field);
    pointerDown(field, 200, 100);
    pointerUp(field, 100, 100);
    expect(seen).toEqual([]);
  });

  it("ignores swipes started under the opt-out", () => {
    const inner = document.createElement("div");
    inner.setAttribute("data-noswipe", "");
    root.appendChild(inner);
    pointerDown(inner, 200, 100);
    pointerUp(inner, 100, 100);
    expect(seen).toEqual([]);
  });

  it("reads the touch path with the same thresholds", () => {
    touchDown(root, 200, 100);
    touchUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("ignores a slow touch swipe", () => {
    touchDown(root, 200, 100);
    vi.advanceTimersByTime(800);
    touchUp(root, 100, 100);
    expect(seen).toEqual([]);
  });

  it("stops reporting after the disposer runs", () => {
    dispose();
    pointerDown(root, 200, 100);
    pointerUp(root, 100, 100);
    expect(seen).toEqual([]);
  });
});

function touchMove(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchmove", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).touches = [{ clientX: x, clientY: y }];
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

function touchStart(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchstart", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).touches = [{ clientX: x, clientY: y }];
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

function touchEnd(el: HTMLElement, x: number, y: number): void {
  const event = new Event("touchend", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).touches = [];
  (event as unknown as Record<string, unknown>).changedTouches = [{ clientX: x, clientY: y }];
  el.dispatchEvent(event);
}

function pointerMove(el: HTMLElement, x: number, y: number): void {
  const event = new Event("pointermove", { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = y;
  el.dispatchEvent(event);
}

/** The swipe over the two panes `twoPanes` mounts: Session and Graphs. */
const TWO_PANES = { panes: () => ["session", "graphs"] };

/** Two panes in a row, like the session view mounts them. */
function twoPanes(root: HTMLElement, pane: string): HTMLElement[] {
  root.setAttribute("data-pane", pane);
  const session = document.createElement("section");
  session.className = "swipe-pane";
  const graphs = document.createElement("section");
  graphs.className = "swipe-pane";
  root.append(session, graphs);
  Object.defineProperty(root, "clientWidth", { value: 300, configurable: true });
  return [session, graphs];
}

describe("terminal-origin touch swipes", () => {
  let root: HTMLElement;
  let seen: SwipeDirection[];
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    document.body.appendChild(root);
    seen = [];
    dispose = attachSwipe(root, (direction) => seen.push(direction));
  });

  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("swipes from over the terminal on touch", () => {
    const term = document.createElement("div");
    term.className = "xterm";
    root.appendChild(term);
    touchDown(term, 200, 100);
    touchUp(term, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("keeps ignoring mouse drags started in the terminal", () => {
    const term = document.createElement("div");
    term.className = "terminal";
    root.appendChild(term);
    pointerDown(term, 200, 100);
    pointerUp(term, 100, 100);
    expect(seen).toEqual([]);
  });

  it("survives a capture stopPropagation below the container", () => {
    // The terminal stops one-finger touches in capture on .term-fit; the
    // container listens in capture above it, so the swipe still starts.
    const fit = document.createElement("div");
    fit.className = "term-fit";
    const term = document.createElement("div");
    term.className = "xterm";
    fit.appendChild(term);
    root.appendChild(fit);
    fit.addEventListener(
      "touchstart",
      (event) => event.stopPropagation(),
      { capture: true },
    );
    touchDown(term, 200, 100);
    touchUp(term, 100, 100);
    expect(seen).toEqual(["left"]);
  });
});

describe("follow-the-finger drags", () => {
  let root: HTMLElement;
  let seen: SwipeDirection[];
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    document.body.appendChild(root);
    seen = [];
  });

  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("moves both panes with the finger and commits on release", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    const [session, graphs] = twoPanes(root, "session");
    touchStart(root, 200, 100);
    touchMove(root, 150, 100);
    expect(root.dataset.swiping).toBe("");
    expect(session.style.transform).toBe("translate3d(-50px, 0, 0)");
    expect(graphs.style.transform).toBe("translate3d(-50px, 0, 0)");
    touchEnd(root, 100, 100);
    expect(seen).toEqual(["left"]);
    expect(root.dataset.swiping).toBeUndefined();
    expect(session.style.transform).toBe("");
  });

  it("springs back when an undecided-then-small swipe is abandoned", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    const [session] = twoPanes(root, "session");
    touchStart(root, 200, 100);
    touchMove(root, 150, 100);
    expect(root.dataset.swiping).toBe("");
    touchEnd(root, 170, 100);
    expect(seen).toEqual([]);
    // The spring returns to the resting offset first, then clears.
    expect(session.style.transform).toBe("translate3d(0px, 0, 0)");
    vi.advanceTimersByTime(220);
    expect(session.style.transform).toBe("");
    expect(root.dataset.swiping).toBeUndefined();
  });

  it("clamps the drag to one pane width each way", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), {
      panes: () => ["session", "graphs"],
    });
    const [, graphs] = twoPanes(root, "session");
    touchStart(root, 200, 100);
    touchMove(root, -300, 100);
    expect(graphs.style.transform).toBe("translate3d(-300px, 0, 0)");
    // Swiping outward from the session pane goes nowhere.
    touchMove(root, 250, 100);
    expect(graphs.style.transform).toBe("translate3d(0px, 0, 0)");
    touchEnd(root, 250, 100);
    expect(seen).toEqual([]);
  });

  it("orders the default session panes Files, Session, Graphs", () => {
    root.setAttribute("data-pane", "session");
    const files = document.createElement("section");
    const session = document.createElement("section");
    const graphs = document.createElement("section");
    for (const pane of [files, session, graphs]) {
      pane.className = "swipe-pane";
    }
    root.append(files, session, graphs);
    Object.defineProperty(root, "clientWidth", { value: 300, configurable: true });
    dispose = attachSwipe(root, (direction) => seen.push(direction));
    // Session sits second: its resting offset is one width back, so a
    // left drag of 100 px lands at -400 and a right drag at -200 (every
    // pane shares the offset). A Session-first order would give -100 and 0.
    touchStart(root, 200, 100);
    touchMove(root, 100, 100);
    expect(graphs.style.transform).toBe("translate3d(-400px, 0, 0)");
    touchEnd(root, 100, 100);
    touchStart(root, 100, 100);
    touchMove(root, 200, 100);
    expect(files.style.transform).toBe("translate3d(-200px, 0, 0)");
    touchEnd(root, 200, 100);
    expect(seen).toEqual(["left", "right"]);
  });

  it("starts the graphs pane one width over and drags it back", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    const [session] = twoPanes(root, "graphs");
    touchStart(root, 100, 100);
    touchMove(root, 150, 100);
    expect(session.style.transform).toBe("translate3d(-250px, 0, 0)");
    touchEnd(root, 200, 100);
    expect(seen).toEqual(["right"]);
  });

  it("follows the mouse past the lock and commits on release", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    const [session] = twoPanes(root, "session");
    pointerDown(root, 200, 100);
    pointerMove(root, 150, 100);
    expect(session.style.transform).toBe("translate3d(-50px, 0, 0)");
    pointerUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("a vertical-first gesture locks out the swipe", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    twoPanes(root, "session");
    touchStart(root, 200, 100);
    touchMove(root, 202, 130);
    expect(root.dataset.swiping).toBeUndefined();
    touchEnd(root, 0, 130);
    expect(seen).toEqual([]);
  });

  it("ignores a touch pointercancel mid-drag and still commits", () => {
    // The browser cancels the touch's pointer events when it claims the
    // scroll, but the touch sequence continues: the swipe must survive it.
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    twoPanes(root, "session");
    touchStart(root, 200, 100);
    touchMove(root, 150, 100);
    const cancel = new Event("pointercancel", { bubbles: true, cancelable: true });
    (cancel as unknown as Record<string, unknown>).pointerType = "touch";
    (cancel as unknown as Record<string, unknown>).clientX = 0;
    (cancel as unknown as Record<string, unknown>).clientY = 0;
    root.dispatchEvent(cancel);
    expect(root.dataset.swiping).toBe("");
    touchEnd(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("a mouse pointercancel abandons the drag", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), TWO_PANES);
    const [session] = twoPanes(root, "session");
    pointerDown(root, 200, 100);
    pointerMove(root, 150, 100);
    expect(root.dataset.swiping).toBe("");
    const cancel = new Event("pointercancel", { bubbles: true, cancelable: true });
    (cancel as unknown as Record<string, unknown>).pointerType = "mouse";
    root.dispatchEvent(cancel);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(220);
    expect(session.style.transform).toBe("");
  });

  it("a second finger cancels the swipe", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction));
    twoPanes(root, "session");
    touchStart(root, 200, 100);
    const second = new Event("touchstart", { bubbles: true, cancelable: true });
    (second as unknown as Record<string, unknown>).touches = [
      { clientX: 200, clientY: 100 },
      { clientX: 220, clientY: 100 },
    ];
    root.dispatchEvent(second);
    touchEnd(root, 100, 100);
    expect(seen).toEqual([]);
  });
});

describe("swipe guards", () => {
  let root: HTMLElement;
  let seen: SwipeDirection[];
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    document.body.appendChild(root);
    seen = [];
  });

  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
    vi.useRealTimers();
    if ("visualViewport" in globalThis) {
      try {
        delete (globalThis as Record<string, unknown>).visualViewport;
      } catch {
        (globalThis as Record<string, unknown>).visualViewport = undefined;
      }
    }
  });

  it("yields while the terminal holds a selection", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), {
      hasSelection: () => true,
    });
    touchStart(root, 200, 100);
    touchMove(root, 100, 100);
    expect(root.dataset.swiping).toBeUndefined();
    touchEnd(root, 100, 100);
    expect(seen).toEqual([]);
  });

  it("swipes when nothing is selected", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction), {
      hasSelection: () => false,
    });
    touchDown(root, 200, 100);
    touchUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
  });

  it("yields while pinch-zoomed", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction));
    (globalThis as Record<string, unknown>).visualViewport = { scale: 2 };
    touchDown(root, 200, 100);
    touchUp(root, 100, 100);
    expect(seen).toEqual([]);
  });

  it("yields while a wide terminal can still pan sideways", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction));
    const pane = document.createElement("div");
    pane.className = "term-pane";
    pane.style.overflowX = "auto";
    root.appendChild(pane);
    Object.defineProperty(pane, "scrollWidth", { value: 600, configurable: true });
    Object.defineProperty(pane, "clientWidth", { value: 300, configurable: true });
    Object.defineProperty(pane, "scrollLeft", { value: 0, configurable: true });
    touchStart(pane, 200, 100);
    touchMove(pane, 100, 100);
    expect(root.dataset.swiping).toBeUndefined();
    touchEnd(pane, 100, 100);
    expect(seen).toEqual([]);
  });

  it("swipes once the wide terminal reaches its pan edge", () => {
    dispose = attachSwipe(root, (direction) => seen.push(direction));
    const pane = document.createElement("div");
    pane.className = "term-pane";
    pane.style.overflowX = "auto";
    root.appendChild(pane);
    Object.defineProperty(pane, "scrollWidth", { value: 600, configurable: true });
    Object.defineProperty(pane, "clientWidth", { value: 300, configurable: true });
    Object.defineProperty(pane, "scrollLeft", { value: 300, configurable: true });
    touchStart(pane, 200, 100);
    touchEnd(pane, 100, 100);
    expect(seen).toEqual(["left"]);
  });
});

describe("onboarded flag", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("starts false and persists once set", () => {
    expect(isOnboarded()).toBe(false);
    setOnboarded();
    expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
    expect(isOnboarded()).toBe(true);
  });

  it("resetOnboarding clears the flag so the tutorial shows again", () => {
    setOnboarded();
    expect(isOnboarded()).toBe(true);
    resetOnboarding();
    expect(localStorage.getItem(ONBOARD_KEY)).toBeNull();
    expect(isOnboarded()).toBe(false);
  });

  it("survives a corrupt store without throwing", () => {
    const broken: Storage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
      clear: () => {},
      key: () => null,
      get length() {
        return 0;
      },
    };
    expect(isOnboarded(broken)).toBe(false);
    expect(() => setOnboarded(broken)).not.toThrow();
    expect(() => resetOnboarding(broken)).not.toThrow();
  });
});

describe("swipe over a custom pane order", () => {
  const HOME_WITH_FILES = ["files", "sessions", "graphs"];
  let root: HTMLElement;
  let seen: SwipeDirection[];

  /** Attach over a row showing `pane` with the given order; returns the disposer. */
  function attach(pane: string, panes: string[]): () => void {
    root.setAttribute("data-pane", pane);
    return attachSwipe(root, (direction) => seen.push(direction), { panes: () => panes });
  }

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    seen = [];
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("reports a left swipe from the first pane and a right swipe from the middle one", () => {
    const dispose = attach("files", HOME_WITH_FILES);
    pointerDown(root, 300, 100);
    pointerUp(root, 100, 100);
    expect(seen).toEqual(["left"]);
    dispose();

    const middle = attach("sessions", HOME_WITH_FILES);
    pointerDown(root, 100, 100);
    pointerUp(root, 300, 100);
    expect(seen).toEqual(["left", "right"]);
    middle();
  });

  it("never moves past the first pane to the right", () => {
    const dispose = attach("files", HOME_WITH_FILES);
    pointerDown(root, 100, 100);
    pointerUp(root, 300, 100);
    expect(seen).toEqual([]);
    dispose();
  });

  it("never moves past the last pane to the left", () => {
    const dispose = attach("graphs", HOME_WITH_FILES);
    pointerDown(root, 300, 100);
    pointerUp(root, 100, 100);
    expect(seen).toEqual([]);
    dispose();
  });

  it("stops at Graphs when Files is not in the order", () => {
    const dispose = attach("graphs", ["sessions", "graphs"]);
    pointerDown(root, 300, 100);
    pointerUp(root, 100, 100);
    expect(seen).toEqual([]);
    dispose();
  });

  it("never commits a vertical drag", () => {
    const dispose = attach("graphs", HOME_WITH_FILES);
    pointerDown(root, 100, 100);
    pointerUp(root, 100, 300);
    expect(seen).toEqual([]);
    dispose();
  });
});
