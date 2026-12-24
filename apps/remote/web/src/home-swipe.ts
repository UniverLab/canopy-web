// SPDX-License-Identifier: Apache-2.0
// The home screen's swipe between Sessions, Graphs and Files: the same
// gesture the session's panes use (attachSwipe), with the home's own
// pane order. The home defines no thresholds of its own. A swipe that
// starts on a row never opens it: the click that a pointer drag can
// leave behind is swallowed for a moment after the swipe commits.

import type { HomeTab } from "./graph-route.js";
import { attachSwipe } from "./swipe-pane.js";

/** The home's panes in swipe order, left to right. */
const HOME_PANES_WITH_FILES: HomeTab[] = ["sessions", "graphs", "files"];
const HOME_PANES_WITHOUT_FILES: HomeTab[] = ["sessions", "graphs"];

/** A click within this long after a committed swipe is the drag's echo. */
const CLICK_ECHO_MS = 100;

/**
 * Swipe `host` (the `.swipe-panes` row of the home) between the home's
 * panes: a left swipe selects the neighbour on the right, a right swipe
 * the one on the left, never wrapping. Files is part of the order only
 * while `filesOn` says so. Returns the disposer.
 */
export function attachHomeSwipe(
  host: HTMLElement,
  select: (tab: HomeTab) => void,
  filesOn: () => boolean,
): () => void {
  const order = (): HomeTab[] => (filesOn() ? HOME_PANES_WITH_FILES : HOME_PANES_WITHOUT_FILES);
  let echoUntil = 0;

  const onSwipe = (direction: "left" | "right"): void => {
    const panes = order();
    const at = panes.indexOf((host.getAttribute("data-pane") ?? "") as HomeTab);
    const next = panes[direction === "left" ? at + 1 : at - 1];
    echoUntil = Date.now() + CLICK_ECHO_MS;
    if (next !== undefined) {
      select(next);
    }
  };

  const swallowEcho = (event: Event): void => {
    if (Date.now() < echoUntil) {
      event.stopPropagation();
      event.preventDefault();
    }
  };

  const dispose = attachSwipe(host, onSwipe, {
    panes: order,
    // An open sheet or the file viewer owns its own gestures.
    hasSelection: () => document.querySelector(".sheet-overlay, #shelf-viewer") !== null,
  });
  host.addEventListener("click", swallowEcho, { capture: true });
  return () => {
    host.removeEventListener("click", swallowEcho, { capture: true });
    dispose();
  };
}
