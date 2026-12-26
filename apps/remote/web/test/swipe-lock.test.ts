// SPDX-License-Identifier: Apache-2.0
// The terminal's size lock during a pane swipe: the size holds while the
// swipe's panes are mid-drag or the terminal's own pane section is
// hidden, and nowhere else. The settle event is one bubbling
// SWIPE_SETTLED on the panes, and a drag that returns to its pane calls
// onReturn once the drag visuals are cleared.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchSwipeSettled, SWIPE_SETTLED, swipeHoldsSize } from "../src/swipe-lock.js";
import { attachSwipe, SWIPE_MIN, type SwipeDirection } from "../src/swipe-pane.js";

/** A .swipe-panes with the Session section holding a terminal pane. */
function panesWith(sectionHidden: boolean): { panes: HTMLElement; term: HTMLElement } {
  const panes = document.createElement("div");
  panes.className = "swipe-panes";
  const section = document.createElement("section");
  section.className = "swipe-pane";
  if (sectionHidden) {
    section.hidden = true;
  }
  const term = document.createElement("div");
  term.id = "term-pane";
  section.appendChild(term);
  panes.appendChild(section);
  document.body.appendChild(panes);
  return { panes, term };
}

describe("swipeHoldsSize", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("holds nothing for a missing element", () => {
    expect(swipeHoldsSize(null)).toBe(false);
  });

  it("holds nothing outside the swipe panes", () => {
    const loose = document.createElement("div");
    document.body.appendChild(loose);
    expect(swipeHoldsSize(loose)).toBe(false);
  });

  it("holds while the panes are mid-drag", () => {
    const { panes, term } = panesWith(false);
    expect(swipeHoldsSize(term)).toBe(false);
    panes.dataset.swiping = "";
    expect(swipeHoldsSize(term)).toBe(true);
  });

  it("holds while the terminal's own section is hidden", () => {
    const { term } = panesWith(true);
    expect(swipeHoldsSize(term)).toBe(true);
  });

  it("holds nothing once the drag ends and the section shows", () => {
    const { panes, term } = panesWith(false);
    panes.dataset.swiping = "";
    delete panes.dataset.swiping;
    expect(swipeHoldsSize(term)).toBe(false);
  });
});

describe("dispatchSwipeSettled", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("dispatches one bubbling SWIPE_SETTLED on the panes", () => {
    const { panes, term } = panesWith(false);
    const onPanes = vi.fn();
    const onDocument = vi.fn();
    panes.addEventListener(SWIPE_SETTLED, onPanes);
    document.addEventListener(SWIPE_SETTLED, onDocument);
    dispatchSwipeSettled(panes);
    expect(onPanes).toHaveBeenCalledTimes(1);
    expect(onDocument).toHaveBeenCalledTimes(1);
    // Dispatched on the panes, not the terminal inside them.
    const fromTerm = vi.fn();
    term.addEventListener(SWIPE_SETTLED, fromTerm);
    dispatchSwipeSettled(panes);
    expect(fromTerm).not.toHaveBeenCalled();
    document.removeEventListener(SWIPE_SETTLED, onDocument);
  });
});

describe("attachSwipe onReturn", () => {
  let root: HTMLElement;
  let returns: number;
  let swiped: SwipeDirection[];
  let dispose: () => void;

  function pointer(type: string, el: HTMLElement, x: number): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    (event as unknown as Record<string, unknown>).clientX = x;
    (event as unknown as Record<string, unknown>).clientY = 100;
    el.dispatchEvent(event);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("div");
    root.className = "swipe-panes";
    root.setAttribute("data-pane", "session");
    for (const name of ["session", "graphs"]) {
      const section = document.createElement("section");
      section.className = "swipe-pane";
      section.setAttribute("data-pane", name);
      root.appendChild(section);
    }
    document.body.appendChild(root);
    returns = 0;
    swiped = [];
    dispose = attachSwipe(root, (direction) => swiped.push(direction), {
      panes: () => ["session", "graphs"],
      onReturn: () => {
        returns += 1;
      },
    });
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("calls onReturn for a short drag that springs back, after the drag marker is gone", () => {
    pointer("pointerdown", root, 200);
    pointer("pointermove", root, 200 - 30);
    expect(root.hasAttribute("data-swiping")).toBe(true);
    pointer("pointerup", root, 200 - 30);
    expect(swiped).toEqual([]);
    expect(returns).toBe(0);
    vi.advanceTimersByTime(300);
    expect(root.hasAttribute("data-swiping")).toBe(false);
    expect(returns).toBe(1);
  });

  it("does not call onReturn for a committed swipe", () => {
    pointer("pointerdown", root, 200);
    pointer("pointermove", root, 200 - SWIPE_MIN - 40);
    pointer("pointerup", root, 200 - SWIPE_MIN - 40);
    expect(swiped).toEqual(["left"]);
    vi.advanceTimersByTime(300);
    expect(returns).toBe(0);
  });
});
