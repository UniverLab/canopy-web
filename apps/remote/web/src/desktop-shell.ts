// SPDX-License-Identifier: Apache-2.0
// The shell's half of the computer split: the synchronously-created
// session pane with its phone behavior (the computer-only turns forward
// to the loaded chrome), the phone Files uploads, and the chunk's
// one-time mount. The loader stays tiny; this module holds the wiring.

import { mountFilesPage } from "./attach-wiring.js";
import type { AttachPending } from "./attach-pending.js";
import type { createDesktopColumn, SharedColumnHooks } from "./desktop-column-hooks.js";
import { columnSkeletonHtml, loadDesktop, paintSessionRailSkeleton, type DesktopApi } from "./desktop-lazy.js";
import type { GraphsListCallbacks } from "./graphs-list.js";
import { syncSessionHeader } from "./session-chrome.js";
import type { SidePanelKind } from "./session-side-panel.js";
import { isDesktopLayout } from "./terminal-prefs.js";
import type { SessionItem } from "./protocol.js";
import type { SyncView } from "./graphs-sync.js";
import { SessionGraphsPane } from "./session-graphs-pane.js";
import type { SessionPane } from "./session-graphs-pane.js";
import { switchSessionPane } from "./session-pane-switch.js";
import { paintSessionGraphs } from "./session-graphs-paint.js";
import type { PaneGraphsSource } from "./session-graphs-paint.js";
import type { GraphStore } from "./graph-store.js";
import type { SessionDesktop, SessionViewHosts } from "./session-desktop.js";
import type { SessionRoute } from "./session-route.js";
import { HOME_TAB_KEY } from "./terminal-prefs.js";
import type { SessionStore } from "./sessions.js";
import { SidePanel } from "./session-side-panel.js";
import type { ShelfHandle } from "./shelf-controller.js";
import type { UploadView } from "./upload-view.js";

/** What the shell lends the synchronously-created session pane. */
export interface SessionPaneDeps {
  root: HTMLElement;
  /** The loaded computer chrome, or null on a phone or before it lands. */
  getDesktop: () => Pick<
    SessionDesktop,
    "dockPane" | "paintGraphs" | "toggleWeb" | "closeWeb"
  > | null;
  onGraphsRequest: () => void;
  onLeaveSession: () => void;
  onCloseSession: () => void;
  shelf: () => ShelfHandle | null;
  shelfEnabled: () => boolean;
  hasSelection: () => boolean;
  setPaneVisible: (visible: boolean) => void;
  shelfUpdated: () => void;
  setShelfPageVisible: (files: boolean) => void;
  renderPageUploads: () => void;
  renderPanelUploads: () => void;
  graphsSource: () => PaneGraphsSource | null;
  getSyncView: () => SyncView | undefined;
  onOpenGraph: (id: string, name: string) => void;
  webMount: (slot: HTMLElement) => void;
  webUnmount: () => void;
}

/**
 * Create the session view's panes before the computer chunk loads: the
 * phone behavior runs at once, and every computer-only turn forwards to
 * the loaded chrome through getDesktop. The shell adopts this pane into
 * the chrome once it lands, so there is ever one pane.
 */
export function createSessionPane(deps: SessionPaneDeps): {
  pane: SessionGraphsPane;
  dispose: () => void;
} {
  // The phone's Web overlay: the same side panel as a dialog, used only
  // while no computer chrome owns the panel.
  let overlay: HTMLElement | null = null;
  const webPanel = new SidePanel({
    onOpen: (kind, slot) => {
      if (kind === "web") {
        deps.webMount(slot);
      }
    },
    onClose: () => {
      deps.webUnmount();
      overlay?.remove();
      overlay = null;
    },
  });
  const togglePhoneWeb = (): void => {
    if (webPanel.pane === "web") {
      webPanel.close();
      return;
    }
    overlay?.remove();
    overlay = document.createElement("div");
    overlay.id = "web-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Web");
    deps.root.append(overlay);
    webPanel.mount(overlay);
    webPanel.open("web");
  };
  const closePhoneWeb = (): void => {
    webPanel.close();
  };
  let paneRef: SessionGraphsPane | null = null;
  const pane = new SessionGraphsPane({
    onGraphsRequest: () => deps.onGraphsRequest(),
    onBack: () => deps.onLeaveSession(),
    onClose: () => deps.onCloseSession(),
    onWebToggle: () => {
      const chrome = deps.getDesktop();
      if (chrome !== null) {
        chrome.toggleWeb();
      } else {
        togglePhoneWeb();
      }
    },
    onWebClose: () => {
      const chrome = deps.getDesktop();
      if (chrome !== null) {
        chrome.closeWeb();
      } else {
        closePhoneWeb();
      }
    },
    isFilesAvailable: () => deps.shelfEnabled(),
    hasSelection: () => deps.hasSelection(),
    onPaneChange: (pane: SessionPane) => {
      if (deps.getDesktop()?.dockPane(pane) === true) {
        return;
      }
      switchSessionPane(deps.root, pane);
      deps.setPaneVisible(pane === "session");
      if (pane === "graphs") {
        const chrome = deps.getDesktop();
        if (chrome !== null) {
          chrome.paintGraphs();
        } else {
          paintSessionGraphs(
            deps.root.querySelector<HTMLElement>("#pane-graphs-list"),
            deps.graphsSource(),
            { onOpen: (id, name) => deps.onOpenGraph(id, name) } satisfies GraphsListCallbacks,
            deps.getSyncView(),
          );
        }
        deps.onGraphsRequest();
      }
      if (deps.shelf() !== null) {
        deps.setShelfPageVisible(pane === "files");
        if (pane === "files") {
          deps.renderPageUploads();
        } else if (pane === "session") {
          deps.shelfUpdated();
          deps.renderPanelUploads();
        }
      }
      paneRef?.focusHeading(deps.root);
    },
  });
  paneRef = pane;
  return {
    pane,
    dispose: () => {
      webPanel.teardown();
      overlay?.remove();
      overlay = null;
    },
  };
}

/**
 * The column hooks every secondary route spreads at construction. Built
 * synchronously from the shell's own closures so the routes never wait
 * for the chunk; the loaded controller reuses the same behavior.
 */
export function sharedColumnHooks(deps: {
  store: Pick<SessionStore, "list" | "exitCode">;
  connectionState: () => string;
  openNew: (preset?: "agent" | "terminal") => void;
  openFilesTab: () => void;
  goSessions: () => void;
}): SharedColumnHooks {
  return {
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
}

/** Lift the spawn flash above the panes on the phone, like the chrome's fill. */
function liftSpawnFlash(root: HTMLElement): void {
  const swipeView = root.querySelector<HTMLElement>("#swipe-session-view");
  const spawnFlash = root.querySelector<HTMLElement>(".flash-ok");
  if (!swipeView || !spawnFlash || spawnFlash.parentElement === swipeView) {
    return;
  }
  swipeView.prepend(spawnFlash);
}

/** Re-query a mounted session view's fill hosts without remounting it. */
export function querySessionHosts(root: ParentNode): SessionViewHosts | null {
  const sessionHost = root.querySelector<HTMLElement>("#session-pane-host");
  const graphsHost = root.querySelector<HTMLElement>("#pane-graphs-list");
  const filesHost = root.querySelector<HTMLElement>("#pane-files-list");
  if (!sessionHost || !graphsHost || !filesHost) {
    return null;
  }
  return { sessionHost, graphsHost, filesHost };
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

/** The side column markup on the graph screen, or its skeleton. */
export function graphColumnMarkup(
  api: DesktopApi | null,
  deps: Pick<GraphColumnDeps, "desktop" | "listSessions" | "exitCodeOf" | "connectionState">,
): string {
  if (!deps.desktop) {
    return "";
  }
  if (api === null) {
    return columnSkeletonHtml();
  }
  return api.secondaryColumnHtml(deps);
}

/** Wire the graph screen's side column: Overview goes home, Files opens the Files tab. */
export function wireGraphColumnHost(
  root: HTMLElement,
  api: DesktopApi,
  deps: Omit<GraphColumnDeps, "desktop" | "listSessions" | "exitCodeOf" | "connectionState">,
  repaint: () => void,
): void {
  api.wireSecondaryColumn(root, {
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
export function paintGraphColumnHost(
  root: HTMLElement,
  api: DesktopApi | null,
  active: boolean,
  deps: GraphColumnDeps,
): void {
  if (!active || !deps.desktop) {
    return;
  }
  const host = root.querySelector("#desktop-column-host");
  if (!host) {
    return;
  }
  host.innerHTML = graphColumnMarkup(api, deps);
  if (api !== null) {
    wireGraphColumnHost(root, api, deps, () => paintGraphColumnHost(root, api, active, deps));
  }
}

/** Mount the phone Files page's upload tray without the computer chrome. */
export function mountPhoneUploads(args: {
  host: HTMLElement;
  route: Pick<SessionRoute, "openId">;
  shelf: ShelfHandle;
  attachments: AttachPending;
  showSession: () => void;
  typeText: (text: string) => void;
}): UploadView {
  return mountFilesPage(args);
}

/** What the shell lends the computer chunk's one-time mount. */
export interface DesktopMountDeps {
  root: HTMLElement;
  store: SessionStore;
  route: () => string;
  getSessionRoute: () => SessionRoute;
  pane: SessionGraphsPane;
  shelf: ShelfHandle | null;
  graphsStore: GraphStore | null;
  getSyncView: () => SyncView | undefined;
  hasSelection: () => boolean;
  isSessionRoute: () => boolean;
  onOpenSession: (id: string) => void;
  onLeaveSession: () => void;
  onOpenNew: () => void;
  onNewTerminal?: () => void;
  isConnected: () => boolean;
  onLayoutMode: () => void;
  connectionState: () => string;
  openFilesTab: () => void;
  goSessions: () => void;
  home: {
    paintHome: () => void;
    repaintColumns: () => void;
    paintGraphColumn: () => void;
    syncConnection: () => void;
  };
  rail: () => void;
  metrics: { paintColumn: () => void; syncConnection: () => void };
  settings: { paintColumn: () => void };
  sessionRoute: {
    readonly openId: string | null;
    readonly openName: string;
    openBuilder: () => void;
    openQuickPrompts: () => void;
    stepFontSize: (delta: 1 | -1) => void;
    searchText: () => string;
    tapClose: () => void;
  };
  settingsRoute: { open: () => void };
  graphRoute: {
    selectHomeTab: (tab: "sessions" | "graphs" | "files") => void;
  };
  openNew: () => void;
  openGraph: (id: string, name: string) => void;
  goHome: () => void;
  onGraphsRequest: () => void;
  onGraphControl: (req: string, id: string, action: "pause" | "continue") => void;
  attachments: AttachPending;
  typeText: (text: string) => void;
}

/** The mounted computer runtime the shell keeps for the session. */
export interface DesktopRuntime {
  desktop: SessionDesktop;
  column: ReturnType<typeof createDesktopColumn>;
  unwireKeys: () => void;
}

/**
 * Mount the computer chunk's runtime once it lands: the session chrome
 * adopts the shell's pane, the column controller starts, and the keys go
 * on. Everything the shell painted synchronously stays; the next render
 * hydrates it.
 */
export function mountDesktopChunk(api: DesktopApi, deps: DesktopMountDeps): DesktopRuntime {
  const desktop = new api.SessionDesktop({
    root: deps.root,
    store: deps.store,
    getSessionRoute: deps.getSessionRoute,
    shelf: deps.shelf,
    graphsStore: deps.graphsStore,
    getSyncView: deps.getSyncView,
    hasSelection: deps.hasSelection,
    isSessionRoute: deps.isSessionRoute,
    onOpenSession: (id) => deps.onOpenSession(id),
    onLeaveSession: () => deps.onLeaveSession(),
    onOpenNew: () => deps.onOpenNew(),
    onNewTerminal: deps.onNewTerminal,
    isConnected: () => deps.isConnected(),
    onLayoutMode: () => deps.onLayoutMode(),
    onGraphsRequest: () => deps.onGraphsRequest(),
    onOpenGraph: (id, name) => deps.openGraph(id, name),
  });
  desktop.adoptPane(deps.pane);
  desktop.bindFileSenders(deps.attachments, deps.typeText);
  const column = api.createDesktopColumn({
    route: () => deps.route(),
    store: deps.store,
    connectionState: () => deps.connectionState(),
    openNew: () => deps.openNew(),
    openFilesTab: () => deps.openFilesTab(),
    goSessions: () => deps.goSessions(),
    home: () => deps.home,
    rail: () => deps.rail(),
    metrics: () => deps.metrics,
    settings: () => deps.settings,
  });
  const unwireKeys = api.wireDesktopKeys(
    deps.root,
    {
      route: () => deps.route(),
      store: deps.store,
      sessionRoute: deps.sessionRoute,
      settingsRoute: deps.settingsRoute,
      graphRoute: deps.graphRoute,
      desktopColumn: { repaint: () => column.repaint() },
      openNew: () => deps.openNew(),
      openGraph: (id, name) => deps.openGraph(id, name ?? id),
      goHome: () => deps.goHome(),
    },
    {
      onOpenSession: (id) => deps.onOpenSession(id),
      onLeaveSession: () => deps.onLeaveSession(),
      onGraphControl: (req, id, action) => deps.onGraphControl(req, id, action),
    },
  );
  return { desktop, column, unwireKeys };
}

/** The graph route's surface the computer column drives. */
export interface GraphRouteHost {
  paintHome(): void;
  repaintColumns(): void;
  paintGraphColumn(): void;
  syncConnection(): void;
  selectHomeTab(tab: "sessions" | "graphs" | "files"): void;
  homeTab: "sessions" | "graphs" | "files";
}

/** The shell callbacks the computer runtime forwards. */
export interface ShellCallbacksHost {
  onOpenSession(id: string, spawnName?: string): void;
  onLeaveSession(): void;
  onGraphsRequest(): void;
  onGraphControl(req: string, id: string, action: "pause" | "continue"): void;
}

/** Everything the lazy computer lifecycle borrows from the shell. */
export interface DesktopHostWiring {
  root: HTMLElement;
  store: SessionStore;
  route: () => string;
  connectionState: () => string;
  sessionRoute: SessionRoute;
  settingsRoute: { open(): void };
  graphRoute: GraphRouteHost;
  metricsRoute: { paintColumn(): void; syncConnection(): void };
  settingsHooks: { paintColumn(): void };
  shelf: ShelfHandle | null;
  graphsStore: GraphStore | null;
  getSyncView: () => SyncView | undefined;
  callbacks: ShellCallbacksHost;
  attachments: AttachPending;
  typeText: (text: string) => void;
  openNew: (preset?: "agent" | "terminal") => void;
  openGraph: (id: string, name?: string) => void;
  goHome: () => void;
  goSessions: () => void;
  openFilesTab: () => void;
  header: () => string;
  attachSessionMenu: (openId: string | null) => void;
  syncSessionFilesTab: (pane: SessionGraphsPane) => void;
  render: () => void;
}

/**
 * The computer layout's lifecycle in one place: the synchronously-created
 * pane with its phone behavior, the one-time chunk mount, the skeleton
 * paints and their hydration, and the layout listener. The shell keeps
 * one host and calls into it; nothing computer-only escapes it.
 */
export class DesktopHost {
  private runtime: DesktopRuntime | null = null;
  private booting = false;
  private disposed = false;
  private unwireKeys: () => void = () => {};
  private phoneUploads: UploadView | null = null;
  private desktopQuery: MediaQueryList | null = null;
  private readonly onDesktopChange = (): void => {
    // Repaint at once so the skeleton reserves the frame while the chunk
    // is in flight; the load hydrates it when it lands.
    this.ensure();
    this.wiring.render();
  };
  readonly pane: SessionGraphsPane;
  private readonly disposePhoneWeb: () => void;

  constructor(private readonly wiring: DesktopHostWiring) {
    const built = createSessionPane({
      root: wiring.root,
      getDesktop: () => this.runtime?.desktop ?? null,
      onGraphsRequest: () => wiring.callbacks.onGraphsRequest(),
      onLeaveSession: () => wiring.callbacks.onLeaveSession(),
      onCloseSession: () => wiring.sessionRoute.tapClose(),
      shelf: () => wiring.shelf,
      shelfEnabled: () => wiring.shelf?.enabled() === true,
      hasSelection: () => wiring.sessionRoute.hasSelection(),
      setPaneVisible: (visible) => wiring.sessionRoute.setPaneVisible(visible),
      shelfUpdated: () => wiring.sessionRoute.shelfUpdated(),
      setShelfPageVisible: (files) => wiring.shelf?.setPageVisible(files),
      renderPageUploads: () => this.renderPageUploads(),
      renderPanelUploads: () => this.renderPanelUploads(),
      graphsSource: () => wiring.graphsStore,
      getSyncView: () => wiring.getSyncView(),
      onOpenGraph: (id, name) => wiring.openGraph(id, name),
      webMount: (slot) => {
        wiring.sessionRoute.webView?.mount(slot);
      },
      webUnmount: () => {
        wiring.sessionRoute.webView?.unmount();
      },
    });
    this.pane = built.pane;
    this.disposePhoneWeb = built.dispose;
    try {
      if (typeof globalThis.matchMedia === "function") {
        this.desktopQuery = globalThis.matchMedia("(min-width: 1024px) and (pointer: fine)");
        this.desktopQuery.addEventListener?.("change", this.onDesktopChange);
      }
    } catch {
      // No layout listener: the paints below still trigger the load.
      this.desktopQuery = null;
    }
  }

  /** The loaded computer chrome, or null on a phone or before it lands. */
  getDesktop(): SessionDesktop | null {
    return this.runtime?.desktop ?? null;
  }

  /** Load the computer chunk once when its layout is up; hydrate after. */
  ensure(): void {
    if (this.disposed || this.booting || this.runtime !== null || !isDesktopLayout()) {
      return;
    }
    const route = this.wiring.route();
    if (route !== "sessions" && route !== "session" && route !== "graph" && route !== "metrics" && route !== "settings") {
      return;
    }
    this.booting = true;
    void loadDesktop().then((api) => {
      if (this.disposed) {
        return;
      }
      this.runtime = mountDesktopChunk(api, {
        root: this.wiring.root,
        store: this.wiring.store,
        route: () => this.wiring.route(),
        getSessionRoute: () => this.wiring.sessionRoute,
        pane: this.pane,
        shelf: this.wiring.shelf,
        graphsStore: this.wiring.graphsStore,
        getSyncView: () => this.wiring.getSyncView(),
        hasSelection: () => this.wiring.sessionRoute.hasSelection(),
        isSessionRoute: () => this.wiring.route() === "session",
        onOpenSession: (id) => this.wiring.callbacks.onOpenSession(id),
        onLeaveSession: () => this.wiring.callbacks.onLeaveSession(),
        onOpenNew: () => this.wiring.openNew(),
        onNewTerminal: () => this.wiring.openNew("terminal"),
        isConnected: () => this.wiring.connectionState() === "connected",
        onLayoutMode: () => {
          if (this.wiring.route() === "session") {
            this.wiring.render();
          }
        },
        connectionState: () => this.wiring.connectionState(),
        openFilesTab: () => this.wiring.openFilesTab(),
        goSessions: () => this.wiring.goSessions(),
        home: this.wiring.graphRoute,
        rail: () => {
          this.runtime?.desktop.paintRail();
        },
        metrics: this.wiring.metricsRoute,
        settings: this.wiring.settingsHooks,
        sessionRoute: this.wiring.sessionRoute,
        settingsRoute: this.wiring.settingsRoute,
        graphRoute: this.wiring.graphRoute,
        openNew: () => this.wiring.openNew(),
        openGraph: (id, name) => this.wiring.openGraph(id, name),
        goHome: () => this.wiring.goHome(),
        onGraphsRequest: () => this.wiring.callbacks.onGraphsRequest(),
        onGraphControl: (req, id, action) => this.wiring.callbacks.onGraphControl(req, id, action),
        attachments: this.wiring.attachments,
        typeText: (text) => this.wiring.typeText(text),
      });
      this.unwireKeys = this.runtime.unwireKeys;
      this.wiring.render();
    });
  }

  /** Paint the session route: skeleton on a computer, panes at once. */
  paintSession(): void {
    const wiring = this.wiring;
    const root = wiring.root;
    // The computer layout shares one frame: the topbar rides above the
    // session view. The rail's skeleton holds its space until the chunk
    // hydrates it; the phone mounts its panes with uploads at once.
    const wantDesktop = isDesktopLayout();
    if (wantDesktop) {
      this.ensure();
    }
    if (root.querySelector("#swipe-session-view")) {
      syncSessionHeader(root, wiring.route() === "session", wantDesktop, wiring.header);
      if (this.runtime !== null) {
        if (root.querySelector("#swipe-session-view > .desktop-body") === null) {
          this.runtime.desktop.mountChrome();
          const hosts = querySessionHosts(root);
          if (hosts !== null) {
            this.phoneUploads = null;
            this.runtime.desktop.fillChrome(hosts);
          }
        } else {
          this.runtime.desktop.paint();
        }
      } else if (wantDesktop) {
        paintSessionRailSkeleton(root);
      } else {
        liftSpawnFlash(root);
      }
      wiring.attachSessionMenu(wiring.sessionRoute.openId);
      return;
    }
    const hosts = this.pane.mount(root);
    syncSessionHeader(root, wiring.route() === "session", wantDesktop, wiring.header);
    if (this.runtime !== null) {
      this.runtime.desktop.mountChrome();
    } else if (wantDesktop) {
      paintSessionRailSkeleton(root);
    }
    if (this.runtime === null && wiring.shelf !== null) {
      this.phoneUploads = mountPhoneUploads({
        host: hosts.filesHost,
        route: wiring.sessionRoute,
        shelf: wiring.shelf,
        attachments: wiring.attachments,
        showSession: () => this.pane.setPane("session"),
        typeText: (text) => wiring.typeText(text),
      });
    }
    this.pane.setSessionName(wiring.sessionRoute.openName);
    wiring.sessionRoute.setHost(hosts.sessionHost);
    wiring.sessionRoute.setPaneVisible(this.pane.pane === "session");
    if (this.pane.pane === "session") {
      wiring.sessionRoute.render();
    }
    if (this.runtime !== null) {
      this.runtime.desktop.fillChrome(hosts);
    } else {
      liftSpawnFlash(root);
    }
    wiring.syncSessionFilesTab(this.pane);
    wiring.attachSessionMenu(wiring.sessionRoute.openId);
  }

  /** The store changed: keep the home list live before or without the chunk. */
  repaintColumns(): void {
    if (this.runtime !== null) {
      this.runtime.column.repaint();
      return;
    }
    if (this.wiring.route() === "sessions") {
      this.wiring.graphRoute.paintHome();
    }
  }

  /** After a connection patch, update the active view before or without the chunk. */
  syncConnection(): void {
    if (this.runtime !== null) {
      this.runtime.column.syncConnection();
      return;
    }
    this.wiring.graphRoute.syncConnection();
    this.wiring.metricsRoute.syncConnection();
    if (this.wiring.route() === "sessions") {
      this.wiring.graphRoute.repaintColumns();
    }
  }

  /** The tray's rows on the Files pane, computer or phone. */
  renderPageUploads(): void {
    if (this.runtime !== null) {
      this.runtime.desktop.renderPageUploads();
    } else {
      this.phoneUploads?.render();
    }
  }

  /** The computer panel's tray rows; a no-op without the chrome. */
  renderPanelUploads(): void {
    this.runtime?.desktop.renderPanelUploads();
  }

  /** Paint the graphs half where it shows without tearing the terminal. */
  paintGraphs(): void {
    if (this.runtime !== null) {
      this.runtime.desktop.paintGraphs();
      return;
    }
    // Phone or before the chunk lands: the graphs pane paints in place
    // like the pane switch does, so the list arrives without the chrome.
    if (this.wiring.route() !== "session") {
      return;
    }
    const slot = this.wiring.root.querySelector<HTMLElement>("#pane-graphs-list");
    if (!slot) {
      return;
    }
    paintSessionGraphs(
      slot,
      this.wiring.graphsStore,
      { onOpen: (id, name) => this.wiring.openGraph(id, name) },
      this.wiring.getSyncView(),
    );
  }

  /** The panel kind showing on the computer, if any. */
  panelPane(): SidePanelKind | null {
    return this.runtime?.desktop.panelPane ?? null;
  }

  /** Sheets close: the trays drop their rows with them. */
  clearPageUploads(): void {
    this.runtime?.desktop.clearPageUploads();
    this.phoneUploads = null;
  }

  dispose(): void {
    this.disposed = true;
    this.desktopQuery?.removeEventListener?.("change", this.onDesktopChange);
    this.unwireKeys();
    this.runtime?.column.dispose();
    this.runtime?.desktop.dispose();
    this.runtime = null;
    this.disposePhoneWeb();
    this.desktopQuery = null;
  }
}
