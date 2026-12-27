// SPDX-License-Identifier: Apache-2.0
// The terminal's size lock while the session's panes change. A swipe
// shows the neighbouring pane beside the terminal for the length of the
// drag, which grows the terminal's fit box and would send a new size to
// the host. The size stays put from the first finger to the settled
// layout: refit and the size assert both ask swipeHoldsSize first, and
// the swipe announces the settled layout with SWIPE_SETTLED.

/** The event a swipe dispatches on `.swipe-panes` once the layout settled. */
export const SWIPE_SETTLED = "swipe-settled";

/**
 * True while the terminal at `el` must keep its size: its `.swipe-panes`
 * is mid-drag, or its own `.swipe-pane` section is hidden. Elements
 * outside the swipe panes never hold.
 */
export function swipeHoldsSize(el: Element | null): boolean {
  if (el === null) {
    return false;
  }
  const panes = el.closest(".swipe-panes");
  if (panes === null) {
    return false;
  }
  if (panes.hasAttribute("data-swiping")) {
    return true;
  }
  const section = el.closest(".swipe-pane");
  return section !== null && section.hasAttribute("hidden");
}

/** Announce that the shown pane settled: one bubbling SWIPE_SETTLED on `panes`. */
export function dispatchSwipeSettled(panes: Element): void {
  panes.dispatchEvent(new Event(SWIPE_SETTLED, { bubbles: true }));
}
