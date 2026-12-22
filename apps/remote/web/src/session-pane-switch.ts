// SPDX-License-Identifier: Apache-2.0
// In-place switch between the session view's terminal pane and its graphs
// pane: flips visibility, tab selection and edge-handle label without
// re-rendering the view, so the terminal DOM and live xterm buffer stay
// mounted while hidden.

import type { SessionPane } from "./session-graphs-pane.js";

/** Toggle the session/graphs swipe panes in place without innerHTML. */
export function switchSessionPane(root: ParentNode, pane: SessionPane): void {
  const showSession = pane === "session";
  root.querySelector(".swipe-panes")?.setAttribute("data-pane", pane);
  const sessionPane = root.querySelector<HTMLElement>("#session-pane");
  if (sessionPane) {
    sessionPane.hidden = !showSession;
  }
  const graphsPane = root.querySelector<HTMLElement>("#graphs-pane");
  if (graphsPane) {
    graphsPane.hidden = showSession;
  }
  root.querySelector("#pane-tab-session")?.setAttribute("aria-selected", String(showSession));
  root.querySelector("#pane-tab-graphs")?.setAttribute("aria-selected", String(!showSession));
  root
    .querySelector("#swipe-edge")
    ?.setAttribute("aria-label", showSession ? "Show graphs" : "Show session");
}
