// SPDX-License-Identifier: Apache-2.0
// In-place switch between the session view's terminal, graphs and files
// panes: flips visibility and tab selection without re-rendering the
// view, so the terminal DOM and live xterm buffer stay mounted while
// hidden.

import type { SessionPane } from "./session-graphs-pane.js";

/** Toggle the session swipe panes in place without innerHTML. */
export function switchSessionPane(root: ParentNode, pane: SessionPane): void {
  root.querySelector(".swipe-panes")?.setAttribute("data-pane", pane);
  const sessionPane = root.querySelector<HTMLElement>("#session-pane");
  if (sessionPane) {
    sessionPane.hidden = pane !== "session";
  }
  const graphsPane = root.querySelector<HTMLElement>("#graphs-pane");
  if (graphsPane) {
    graphsPane.hidden = pane !== "graphs";
  }
  const filesPane = root.querySelector<HTMLElement>("#files-pane");
  if (filesPane) {
    filesPane.hidden = pane !== "files";
  }
  root.querySelector("#pane-tab-session")?.setAttribute("aria-selected", String(pane === "session"));
  root.querySelector("#pane-tab-graphs")?.setAttribute("aria-selected", String(pane === "graphs"));
  root.querySelector("#pane-tab-files")?.setAttribute("aria-selected", String(pane === "files"));
}
