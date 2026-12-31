// SPDX-License-Identifier: Apache-2.0
// Shell template and secondary-column helpers for GraphRoute: the home
// tab switch, the swipe-panes layout, and the graph screen's side column.

import {
  HOME_HOST_IDS,
  HOME_PANE_IDS,
  HOME_PANE_LABELS,
  secondaryColumnHtml,
  wireSecondaryColumn,
} from "./desktop-overview.js";
import type { HomeTab } from "./graph-route.js";
import type { SessionItem } from "./protocol.js";

/** The localStorage key the home tab persists under across reloads. */
export const HOME_TAB_KEY = "canopy.home-tab";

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
    // One Overview section holds both list hosts side by side; Files
    // keeps its own tab. The swipe only ever flips Files and Overview.
    const overviewHidden = tab === "files" ? " hidden" : "";
    const filesHidden = tab === "files" ? "" : " hidden";
    return (
      `<div class="swipe-panes" data-pane="${tab === "files" ? "files" : "sessions"}">` +
      `<section class="swipe-pane home-overview" id="home-pane-overview" aria-label="Overview"${overviewHidden}>` +
      `<div class="home-overview-lists">` +
      `<div id="${HOME_HOST_IDS["sessions"]}"></div>` +
      `<div id="${HOME_HOST_IDS["graphs"]}"></div>` +
      `</div></section>` +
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

export interface GraphColumnDeps {
  desktop: boolean;
  listSessions: () => SessionItem[];
  exitCodeOf?: (id: string) => number | null;
  connectionState: () => string;
  onOverview: () => void;
  onFiles: () => void;
  onOpenSession: (id: string) => void;
  onNewAgent: () => void;
  onNewTerminal: () => void;
}

/** The side column markup on the graph screen. */
export function graphColumnMarkup(deps: Pick<GraphColumnDeps, "desktop" | "listSessions" | "exitCodeOf" | "connectionState">): string {
  return secondaryColumnHtml(deps);
}

/** Wire the graph screen's side column: Overview goes home, Files opens the Files tab. */
export function wireGraphColumnHost(
  root: HTMLElement,
  deps: Omit<GraphColumnDeps, "desktop" | "listSessions" | "exitCodeOf" | "connectionState">,
  repaint: () => void,
): void {
  wireSecondaryColumn(root, {
    onOverview: deps.onOverview,
    onFiles: () => {
      deps.onFiles();
      try {
        globalThis.localStorage?.setItem(HOME_TAB_KEY, "files");
      } catch {
        // A blocked store keeps the session's tab only.
      }
      deps.onOverview();
    },
    onOpenSession: deps.onOpenSession,
    onNewAgent: deps.onNewAgent,
    onNewTerminal: deps.onNewTerminal,
    repaint,
  });
}

/** Repaint the graph screen's column in place (cards, ages, statuses). */
export function paintGraphColumnHost(root: HTMLElement, active: boolean, deps: GraphColumnDeps): void {
  if (!active || !deps.desktop) {
    return;
  }
  const host = root.querySelector("#desktop-column-host");
  if (!host) {
    return;
  }
  host.innerHTML = graphColumnMarkup(deps);
  wireGraphColumnHost(root, deps, () => paintGraphColumnHost(root, active, deps));
}
