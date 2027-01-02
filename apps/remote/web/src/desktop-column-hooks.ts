// SPDX-License-Identifier: Apache-2.0
// Desktop side-column hooks, working-status expiry timer, and repaint
// dispatch shared by the shell's signed-in routes.

import { HOME_TAB_KEY } from "./graph-route-shell.js";
import type { SessionStore } from "./sessions.js";
import { nextWorkingExpiryMs } from "./session-status.js";

/** Hooks every secondary route shares for rendering the desktop side column. */
export interface SharedColumnHooks {
  listSessions: () => ReturnType<SessionStore["list"]>;
  exitCodeOf: (id: string) => number | null;
  connectionState: () => string;
  newSession: () => void;
  newTerminal: () => void;
  showOverview: () => void;
  showFiles: () => void;
}

export interface DesktopColumnDeps {
  route: () => string;
  store: SessionStore;
  connectionState: () => string;
  openNew: (preset?: "agent" | "terminal") => void;
  openFilesTab: () => void;
  goSessions: () => void;
  home: () => {
    paintHome: () => void;
    repaintColumns: () => void;
    paintGraphColumn: () => void;
    syncConnection: () => void;
  };
  rail: () => void;
  metrics: () => { paintColumn: () => void; syncConnection: () => void };
  settings: () => { paintColumn: () => void };
}

export interface DesktopColumnController {
  hooks: SharedColumnHooks;
  repaint: () => void;
  syncConnection: () => void;
  dispose: () => void;
}

export function createDesktopColumn(deps: DesktopColumnDeps): DesktopColumnController {
  const hooks: SharedColumnHooks = {
    listSessions: () => deps.store.list(),
    exitCodeOf: (id: string) => deps.store.exitCode(id),
    connectionState: () => deps.connectionState(),
    newSession: () => deps.openNew(),
    newTerminal: () => deps.openNew("terminal"),
    showOverview: () => deps.goSessions(),
    showFiles: () => {
      deps.openFilesTab();
      try {
        globalThis.localStorage?.setItem(HOME_TAB_KEY, "files");
      } catch {
        // A blocked store keeps the session's tab only.
      }
      deps.goSessions();
    },
  };

  let workingTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  const clearWorkingTimer = (): void => {
    if (workingTimer !== null) {
      globalThis.clearTimeout(workingTimer);
      workingTimer = null;
    }
  };

  const repaint = (): void => {
    const route = deps.route();
    if (route === "sessions") deps.home().paintHome();
    else if (route === "session") deps.rail();
    else if (route === "graph") deps.home().paintGraphColumn();
    else if (route === "metrics") deps.metrics().paintColumn();
    else if (route === "settings") deps.settings().paintColumn();
    clearWorkingTimer();
    const expiry = nextWorkingExpiryMs(Date.now());
    if (expiry !== null) {
      workingTimer = globalThis.setTimeout(repaint, expiry + 50);
    }
  };

  const syncConnection = (): void => {
    // The disconnect note hangs on the connection, not the frames.
    // Every card follows it at once: the column repaints in place so a
    // lost link reads Disconnected without waiting for a sessions frame.
    deps.home().syncConnection();
    deps.metrics().syncConnection();
    const route = deps.route();
    if (route === "sessions") {
      deps.home().repaintColumns();
    } else if (route === "session") {
      deps.rail();
    } else if (route === "settings") {
      deps.settings().paintColumn();
    }
  };

  // The "Ns ago" labels go stale; refresh the visible route's column.
  const ticker = globalThis.setInterval(repaint, 15000);

  return {
    hooks,
    repaint,
    syncConnection,
    dispose(): void {
      globalThis.clearInterval(ticker);
      clearWorkingTimer();
    },
  };
}
