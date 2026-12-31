// SPDX-License-Identifier: Apache-2.0
// Computer Overview pieces: shared shell + column mount.

import { REMOTE_FOOTER } from "./footer.js";
import { renderDesktopColumn, wireDesktopColumn } from "./desktop-frame.js";
import type { HomeTab } from "./graph-route.js";
import type { SessionItem } from "./protocol.js";
import { readRailCollapsed, writeRailCollapsed } from "./terminal-prefs.js";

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

/** Overview column hooks. */
export interface OverviewColumnHooks {
  /** Sessions the column lists. */
  listSessions: () => SessionItem[];
  /** Host exit code per session, or null. */
  exitCodeOf?: (id: string) => number | null;
  /** False while host link is down. */
  connectionState: () => string;
  /** Open a session from a card. */
  openSession: (id: string) => void;
  /** Open the New dialog from Agents +. */
  newSession: () => void;
  /** Terminals + opener. */
  newTerminal?: () => void;
  /** True on the Files tab. */
  filesActive: () => boolean;
  /** Show Overview lists. */
  showOverview: () => void;
  /** Show Files tab. */
  showFiles: () => void;
}

/** Side column markup. */
export function overviewColumnHtml(hooks: OverviewColumnHooks): string {
  return renderDesktopColumn({
    items: hooks.listSessions(),
    exitCodeOf: (id) => hooks.exitCodeOf?.(id) ?? null,
    openId: null,
    active: hooks.filesActive() ? "files" : "overview",
    collapsed: readRailCollapsed(),
    connected: hooks.connectionState() === "connected",
    nowMs: Date.now(),
  });
}

/** Wire the mounted column. */
export function wireOverviewColumn(
  host: ParentNode,
  hooks: OverviewColumnHooks,
  repaint: () => void,
): void {
  wireDesktopColumn(host, {
    onOverview: () => hooks.showOverview(),
    onFiles: () => hooks.showFiles(),
    onOpenSession: (id) => hooks.openSession(id),
    onNewAgent: () => hooks.newSession(),
    onNewTerminal: () => hooks.newTerminal?.() ?? hooks.newSession(),
    onToggle: (next) => {
      writeRailCollapsed(next);
      repaint();
    },
  });
}

/** Repaint the mounted column in place. */
export function paintOverviewColumn(root: ParentNode, hooks: OverviewColumnHooks): void {
  const host = root.querySelector("#desktop-column-host");
  if (!host) {
    return;
  }
  host.innerHTML = overviewColumnHtml(hooks);
  wireOverviewColumn(host, hooks, () => paintOverviewColumn(root, hooks));
}

/** Side column markup for a secondary route (graph, metrics, settings). */
export function secondaryColumnHtml(hooks: {
  desktop: boolean;
  listSessions: () => SessionItem[];
  exitCodeOf?: (id: string) => number | null;
  connectionState: () => string;
}): string {
  if (!hooks.desktop) {
    return "";
  }
  return renderDesktopColumn({
    items: hooks.listSessions(),
    exitCodeOf: (id) => hooks.exitCodeOf?.(id) ?? null,
    openId: null,
    active: null,
    collapsed: readRailCollapsed(),
    connected: hooks.connectionState() === "connected",
    nowMs: Date.now(),
  });
}

/** Wire a secondary route's mounted column and return its repaint helper. */
export function wireSecondaryColumn(
  root: ParentNode,
  callbacks: {
    onOverview: () => void;
    onFiles: () => void;
    onOpenSession: (id: string) => void;
    onNewAgent: () => void;
    onNewTerminal: () => void;
    repaint: () => void;
  },
): void {
  const host = root.querySelector("#desktop-column-host");
  if (!host) {
    return;
  }
  wireDesktopColumn(host, {
    onOverview: callbacks.onOverview,
    onFiles: callbacks.onFiles,
    onOpenSession: callbacks.onOpenSession,
    onNewAgent: callbacks.onNewAgent,
    onNewTerminal: callbacks.onNewTerminal,
    onToggle: (next) => {
      writeRailCollapsed(next);
      callbacks.repaint();
    },
  });
}

/** Desktop shell: column beside panes. */
export function desktopOverviewShell(parts: {
  header: string;
  banner: string;
  flash: string;
  expired: string;
  column: string;
  panes: string;
}): string {
  return `
    ${parts.header}
    <div class="desktop-frame">
      <div id="desktop-column-host">${parts.column}</div>
      <main class="sessions">
        ${parts.banner}
        ${parts.flash}
        ${parts.expired}
        <div id="offline-hive"></div>
        ${parts.panes}
      </main>
    </div>
    ${REMOTE_FOOTER}`;
}
