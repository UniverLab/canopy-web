// SPDX-License-Identifier: Apache-2.0
// Shell template and secondary-column helpers for GraphRoute: the home
// tab switch, the swipe-panes layout, and the graph screen's side column.

import type { DesktopApi } from "./desktop-lazy.js";
import { columnSkeletonHtml } from "./desktop-lazy.js";
import type { OverviewColumnHooks } from "./desktop-overview.js";
import { REMOTE_FOOTER } from "./footer.js";
import type { HomeTab } from "./graph-route.js";

export { HOME_TAB_KEY } from "./terminal-prefs.js";

/** Home pane sections and hosts. */
export const HOME_PANE_IDS: Record<HomeTab, string> = {
  sessions: "home-pane-sessions",
  graphs: "home-pane-graphs",
  files: "home-pane-files",
};
export const HOME_HOST_IDS: Record<HomeTab, string> = {
  sessions: "session-list",
  graphs: "home-graphs-host",
  files: "home-files-host",
};
export const HOME_PANE_LABELS: Record<HomeTab, string> = {
  sessions: "Sessions",
  graphs: "Graphs",
  files: "Files",
};

/** The phone's three-way switch: the selected tab carries the accent border. */
export function renderHomeTabSwitch(args: {
  tab: HomeTab;
  filesVisible: boolean;
  unseen: number;
}): string {
  // The computer layout has no tab switch: the side column owns navigation.
  return (
    `<div class="tab-switch" role="tablist" aria-label="Home">` +
    (args.filesVisible
      ? `<button type="button" role="tab" data-tab="files" id="home-files-tab" aria-selected="${args.tab === "files"}">Files` +
        `<span class="files-badge" id="home-files-badge"${args.unseen === 0 ? " hidden" : ""}>` +
        `${args.unseen === 0 ? "" : args.unseen}</span></button>`
      : "") +
    `<button type="button" role="tab" data-tab="sessions" aria-selected="${args.tab === "sessions"}">Sessions</button>` +
    `<button type="button" role="tab" data-tab="graphs" aria-selected="${args.tab === "graphs"}">Graphs</button>` +
    `</div>`
  );
}

/**
 * The home's panes in one swipe row: each section holds its tab's list
 * host, and only the shown tab's section is visible.
 */
export function renderHomePanes(args: {
  desktop: boolean;
  tab: HomeTab;
  filesVisible: boolean;
}): string {
  const { desktop, tab, filesVisible } = args;
  if (desktop) {
    // One Overview section holds only the graphs board host; sessions
    // stay in the side column. Files keeps its own tab.
    const overviewHidden = tab === "files" ? " hidden" : "";
    const filesHidden = tab === "files" ? "" : " hidden";
    return (
      `<div class="swipe-panes" data-pane="${tab === "files" ? "files" : "sessions"}">` +
      `<section class="swipe-pane home-overview" id="home-pane-overview" aria-label="Overview"${overviewHidden}>` +
      `<div id="${HOME_HOST_IDS["graphs"]}"></div>` +
      `</section>` +
      (filesVisible
        ? `<section class="swipe-pane" id="${HOME_PANE_IDS["files"]}" aria-label="${HOME_PANE_LABELS["files"]}"${filesHidden}>` +
          `<div id="${HOME_HOST_IDS["files"]}"></div></section>`
        : "") +
      `</div>`
    );
  }
  const section = (pane: HomeTab): string =>
    `<section class="swipe-pane" id="${HOME_PANE_IDS[pane]}" aria-label="${HOME_PANE_LABELS[pane]}"${tab === pane ? "" : " hidden"}>` +
    `<div id="${HOME_HOST_IDS[pane]}"></div></section>`;
  return (
    `<div class="swipe-panes" data-pane="${tab}">` +
    (filesVisible ? section("files") : "") +
    section("sessions") +
    section("graphs") +
    `</div>`
  );
}

/** The side column markup, or its skeleton while the computer chunk loads. */
export function overviewColumnMarkup(api: DesktopApi | null, hooks: OverviewColumnHooks): string {
  return api === null ? columnSkeletonHtml() : api.overviewColumnHtml(hooks);
}

/** The shared computer frame, or its skeleton while the chunk loads. */
export function renderOverviewShell(
  api: DesktopApi | null,
  parts: {
    header: string;
    banner: string;
    flash: string;
    expired: string;
    column: string;
    panes: string;
  },
): string {
  if (api !== null) {
    return api.desktopOverviewShell(parts);
  }
  return (
    `${parts.header}` +
    `<div class="desktop-frame">` +
    `<div id="desktop-column-host">${columnSkeletonHtml()}</div>` +
    `<main class="sessions">${parts.banner}${parts.flash}${parts.expired}${parts.panes}</main>` +
    `</div>` +
    `${REMOTE_FOOTER}`
  );
}

/** Flip the visible home pane, the row's pane name and the tab selection. */
export function showHomePaneDom(root: ParentNode, desktop: boolean, tab: HomeTab): void {
  if (desktop) {
    // Overview shows Sessions and Graphs together; only Files flips.
    root.querySelector(".swipe-panes")?.setAttribute("data-pane", tab === "files" ? "files" : "sessions");
    const overview = root.querySelector<HTMLElement>("#home-pane-overview");
    if (overview) {
      overview.hidden = tab === "files";
    }
    const files = root.querySelector<HTMLElement>(`#${HOME_PANE_IDS["files"]}`);
    if (files) {
      files.hidden = tab !== "files";
    }
    for (const button of root.querySelectorAll<HTMLElement>("[data-tab]")) {
      const name = button.getAttribute("data-tab");
      button.setAttribute(
        "aria-selected",
        String(name === "files" ? tab === "files" : tab !== "files"),
      );
    }
    return;
  }
  root.querySelector(".swipe-panes")?.setAttribute("data-pane", tab);
  for (const pane of ["files", "sessions", "graphs"] as const) {
    const section = root.querySelector<HTMLElement>(`#${HOME_PANE_IDS[pane]}`);
    if (section) {
      section.hidden = pane !== tab;
    }
  }
  for (const button of root.querySelectorAll<HTMLElement>("[data-tab]")) {
    button.setAttribute("aria-selected", String(button.getAttribute("data-tab") === tab));
  }
}


