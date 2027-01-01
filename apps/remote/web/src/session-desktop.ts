// SPDX-License-Identifier: Apache-2.0
// The computer layout's session chrome: the session rail beside the open
// session and the right panel carrying Files or Graphs in a wide window.
// The pane tabs drive the panel; the swipe panes keep the session pane
// while it is open. The layout follows the window: below the computer
// breakpoint the rail and panel leave the flow and the panes are the
// phone layout again.

import type { AttachPending } from "./attach-pending.js";
import { mountFilesPage } from "./attach-wiring.js";
import type { GraphStore } from "./graph-store.js";
import type { SyncView } from "./graphs-sync.js";
import { SessionGraphsPane } from "./session-graphs-pane.js";
import type { SessionGraphsPaneCallbacks } from "./session-graphs-pane.js";
import { switchSessionPane } from "./session-pane-switch.js";
import { restoreControlsToBar } from "./term-controls.js";
import {
  placeBarTools,
  renderDesktopSessionBar,
  restoreBarTools,
  syncDesktopSessionBar,
  wireDesktopSessionBar,
} from "./session-bar.js";
import { paintSessionGraphs } from "./session-graphs-paint.js";
import { renderDesktopColumn, wireDesktopColumn } from "./desktop-frame.js";
import type { SessionRoute } from "./session-route.js";
import type { SessionStore } from "./sessions.js";
import type { ShelfHandle } from "./shelf-controller.js";
import { SidePanel } from "./session-side-panel.js";
import type { SidePanelKind } from "./session-side-panel.js";
import { isDesktopLayout, readRailCollapsed, writeRailCollapsed } from "./terminal-prefs.js";
import type { UploadView } from "./upload-view.js";

export interface SessionDesktopDeps {
  root: HTMLElement;
  store: SessionStore;
  getSessionRoute: () => SessionRoute;
  shelf: ShelfHandle | null;
  graphsStore: GraphStore | null;
  getSyncView: () => SyncView | undefined;
  hasSelection: () => boolean;
  isSessionRoute: () => boolean;
  onOpenSession: (id: string) => void;
  onLeaveSession: () => void;
  onOpenNew: () => void;
  /** The Terminals + button's opener; the agent one reuses onOpenNew. */
  onNewTerminal?: () => void;
  /** False while the browser has no link to the host: every card waits. */
  isConnected: () => boolean;
  /** The breakpoint flipped: the shell repaints what the layout owns. */
  onLayoutMode: () => void;
  onGraphsRequest: () => void;
  onOpenGraph: (id: string, name: string) => void;
}

export interface SessionViewHosts {
  sessionHost: HTMLElement;
  graphsHost: HTMLElement;
  filesHost: HTMLElement;
}

/** The session view's wide-window chrome and the pane routing behind it. */
export class SessionDesktop {
  private desktopMode = false;
  private panelUploads: UploadView | null = null;
  private pageUploads: UploadView | null = null;
  private attachments: AttachPending | null = null;
  private typeText: ((text: string) => void) | null = null;
  // True while the desktop tab intercept reverts to the session pane: the
  // revert's own pane change must not close the panel being toggled.
  private reverting = false;
  private sessionPane: SessionGraphsPane | null = null;
  private webUnsub: (() => void) | null = null;
  private readonly sidePanel: SidePanel;
  /** The panel kind showing now, so close drops the tunnel screen with it. */
  private panelKind: SidePanelKind | null = null;
  /** The phone's overlay host for the side panel; null on the computer. */
  private webOverlay: HTMLElement | null = null;
  private desktopQuery: MediaQueryList | null = null;

  private readonly onDesktopChange = (): void => {
    const next = this.desktopQuery?.matches ?? isDesktopLayout();
    if (next === this.desktopMode) {
      return;
    }
    this.desktopMode = next;
    // The panel lives in the layout: a mode change drops its DOM (the
    // forward survives in the route's screen, reopening resumes it).
    this.closeWeb();
    if (next) {
      this.mountDesktopSession();
      this.paintRail();
      this.mountDesktopBar();
    } else {
      const bar = this.deps.root.querySelector<HTMLElement>("#session-bar");
      if (bar) {
        bar.hidden = true;
      }
      restoreBarTools(this.deps.root);
      restoreControlsToBar(this.deps.root);
    }
    this.deps.onLayoutMode();
  };

  constructor(private readonly deps: SessionDesktopDeps) {
    this.sidePanel = new SidePanel({
      onOpen: (kind, slot) => {
        this.panelKind = kind;
        if (kind !== "web") {
          // Leaving the Web entry drops its listener and DOM; the
          // forward survives in the route's screen for the next open.
          this.route().webView?.unmount();
        }
        if (kind === "graphs") {
          this.panelUploads = null;
          this.deps.shelf?.closePage();
          this.paintGraphs(slot);
          this.deps.onGraphsRequest();
        } else if (kind === "web") {
          // Owner only: the route holds no screen for a guest, so the
          // Web tab that opens this never shows for them.
          this.panelUploads = null;
          this.route().webView?.mount(slot);
        } else {
          const shelf = this.deps.shelf;
          const attachments = this.attachments;
          const typeText = this.typeText;
          if (shelf && attachments && typeText) {
            this.panelUploads = mountFilesPage({
              host: slot,
              route: this.route(),
              shelf,
              attachments,
              showSession: () => this.showSessionPane(),
              typeText,
            });
          } else {
            this.panelUploads = null;
          }
        }
        this.syncPanelTabs(kind);
        this.refitWhenSettled(slot);
      },
      onClose: () => {
        this.panelUploads = null;
        this.deps.shelf?.closePage();
        if (this.panelKind === "web") {
          this.route().webView?.unmount();
        }
        this.panelKind = null;
        // The phone's overlay host goes with the panel; the computer's
        // docked host stays for the next open.
        if (!this.desktopMode) {
          this.webOverlay?.remove();
          this.webOverlay = null;
        }
        this.syncPanelTabs(null);
        this.refitWhenSettled(this.deps.root.querySelector<HTMLElement>("#side-panel"));
      },
    });
    this.watchDesktopLayout();
  }

  /** Drop the layout listener with the shell. */
  dispose(): void {
    this.desktopQuery?.removeEventListener?.("change", this.onDesktopChange);
    this.desktopQuery = null;
    this.webOverlay?.remove();
    this.webOverlay = null;
    this.webUnsub?.();
    this.webUnsub = null;
  }

  private watchDesktopLayout(): void {
    if (this.desktopQuery !== null || typeof globalThis.matchMedia !== "function") {
      return;
    }
    try {
      this.desktopQuery = globalThis.matchMedia("(min-width: 1024px) and (pointer: fine)");
      this.desktopQuery.addEventListener?.("change", this.onDesktopChange);
    } catch {
      this.desktopQuery = null;
    }
  }

  /** The file targets the Files page mounts with, after the shell owns them. */
  bindFileSenders(attachments: AttachPending, typeText: (text: string) => void): void {
    this.attachments = attachments;
    this.typeText = typeText;
  }

  /** The session pane with its tab routing, phone and computer alike. */
  createPane(): SessionGraphsPane {
    const pane = new SessionGraphsPane(this.paneCallbacks());
    this.sessionPane = pane;
    return pane;
  }

  /** The session view mounted: snap the layout, shape the chrome. */
  mountChrome(): void {
    this.desktopMode = isDesktopLayout();
    this.mountDesktopSession();
    this.mountDesktopBar();
    this.wireWebTab();
    // A fresh chrome hides the tab by default: sync it at once so ports
    // (or an open page) already held by the route's screen show it
    // without waiting for the next tunnel frame.
    this.refreshWebTab();
  }

  /**
   * The Web tab follows the tunnel: a forwarded port or an open page
   * shows it on phone and computer alike. Once per shell: the route's
   * screen lives across renders. Not in the constructor: the route it
   * reads is built after this shell, so wiring there would read it
   * before it exists.
   */
  private wireWebTab(): void {
    if (this.webUnsub !== null) {
      return;
    }
    const view = this.route().webView;
    if (!view) {
      return;
    }
    this.webUnsub = view.onChange(() => this.refreshWebTab());
  }

  /**
   * The tunnel changed: the tab follows it in place. Appearing only
   * unhides the tab, never touching the active tab, the selection or
   * the focus. Disappearing while Web is open closes its panel first
   * (while its tab still takes focus) and returns focus to Session.
   */
  private refreshWebTab(): void {
    const view = this.route().webView;
    const visible = !!view && (view.listedPorts.length > 0 || view.isPageOpen);
    if (!visible && this.sidePanel.pane === "web") {
      this.closeWeb();
      this.sessionPane?.syncWebTab(false);
      this.openerFor("session")?.focus();
      return;
    }
    this.sessionPane?.syncWebTab(visible);
    this.syncDesktopBar();
  }

  /** The route rendered into the chrome: lift the flash, fill rail and panes. */
  fillChrome(hosts: SessionViewHosts): void {
    // The spawn flash belongs to the fullscreen view, not the pane body:
    // lift it above the panes so it stays a direct child of the session view.
    const swipeView = this.deps.root.querySelector<HTMLElement>("#swipe-session-view");
    const spawnFlash = hosts.sessionHost.querySelector<HTMLElement>(".flash-ok");
    const notices = swipeView?.querySelector<HTMLElement>(".session-notices") ?? null;
    const placed =
      spawnFlash !== null &&
      (spawnFlash.parentElement === swipeView || (notices !== null && spawnFlash.parentElement === notices));
    if (swipeView && spawnFlash && !placed) {
      // On the computer layout the notices row sits under the chrome, above
      // the panes; elsewhere the flash leads the swipe view as before.
      if (notices && this.desktopMode) {
        notices.append(spawnFlash);
      } else {
        swipeView.prepend(spawnFlash);
      }
    }
    this.paintRail();
    this.paintGraphs(hosts.graphsHost);
    if (this.deps.shelf) {
      this.mountPageUploads(hosts.filesHost);
    }
    this.mountDesktopBar();
  }

  /** A repaint while the view stays mounted: chrome and graphs follow. */
  paint(): void {
    this.paintGraphs();
    this.paintRail();
    this.mountDesktopBar();
  }

  /**
   * The computer layout's session bar: the name, the tabs and the tools
   * in one thin row. The bar renders once (a rebuild would drop the tool
   * buttons riding it); every fill and repaint re-seats those buttons in
   * bar order and syncs the name, the tabs and the font readout. The
   * buttons keep their ids and handlers; only their parent changes. The
   * Keys, Copy and Paste buttons never ride it: they stay in the phone
   * layout, hidden under the computer breakpoint with the old chrome.
   */
  private mountDesktopBar(): void {
    if (!this.deps.isSessionRoute() || !this.desktopMode) {
      return;
    }
    const root = this.deps.root;
    const main = root.querySelector<HTMLElement>("#swipe-session-view");
    const bar = root.querySelector<HTMLElement>("#session-bar");
    if (!main || !bar) {
      return;
    }
    const top = main.querySelector<HTMLElement>(":scope > .session-top");
    if (top && bar.parentElement !== top) {
      top.prepend(bar);
    }
    bar.hidden = false;
    if (!bar.querySelector(".bar-tabs")) {
      bar.innerHTML = renderDesktopSessionBar({
        name: this.route().openName,
        active: this.panelKind ?? "session",
        filesVisible: this.deps.shelf?.enabled() === true,
        webVisible: this.webVisible(),
      });
    }
    placeBarTools(bar, root);
    wireDesktopSessionBar(bar, {
      onTab: (pane) => {
        if (pane === "session") {
          // The pane routing already sits on session while a panel is
          // open, so its own change never fires: close the panel here.
          this.sessionPane?.setPane("session");
          if (this.sidePanel.pane !== null) {
            this.sidePanel.close(bar.querySelector<HTMLElement>(`#bar-tab-${pane}`));
          }
          return;
        }
        this.sessionPane?.setPane(pane);
      },
      onWebToggle: () => this.toggleWeb(),
      onRename: () => this.renameSession(),
      onClose: () => this.closeSession(),
    });
    this.syncDesktopBar();
  }

  /** The bar's live state: name, active tab, Files/Web visibility. */
  private syncDesktopBar(): void {
    const bar = this.deps.root.querySelector<HTMLElement>("#session-bar");
    if (!bar || !bar.querySelector(".bar-tabs")) {
      return;
    }
    syncDesktopSessionBar(bar, {
      name: this.sessionPaneName(),
      active: this.panelKind ?? "session",
      filesVisible: this.deps.shelf?.enabled() === true,
      webVisible: this.webVisible(),
    });
  }

  /** The tunnel shows a port or an open page: the Web tab shows with it. */
  private webVisible(): boolean {
    const view = this.route().webView;
    return !!view && (view.listedPorts.length > 0 || view.isPageOpen);
  }

  /** The open session's name: the route's, like the phone title. */
  private sessionPaneName(): string {
    return this.route().openName;
  }

  /**
   * Rename through the store: prompt for the name, patch the row and the
   * chrome in place, so the terminal never drops to rename it. A blank
   * answer or a dismissal keeps the name.
   */
  private renameSession(): void {
    const id = this.route().openId;
    if (id === null) {
      return;
    }
    const item = this.deps.store.get(id);
    if (item === null) {
      return;
    }
    const current = item.name !== "" ? item.name : this.route().openName;
    const next = globalThis.prompt("Rename session", current);
    if (next === null) {
      return;
    }
    const name = next.trim();
    if (name === "" || name === current) {
      return;
    }
    this.deps.store.add({ ...item, name });
    this.sessionPane?.setSessionName(name);
    this.syncDesktopBar();
  }

  /**
   * Close behind the menu's confirm: only an acceptance closes anything.
   * The route's closer is a two-tap (arm, then kill); the confirm above
   * replaces the arming tap, so both go out together.
   */
  private closeSession(): void {
    if (globalThis.confirm(`Close session "${this.route().openName}"?`) !== true) {
      return;
    }
    this.route().tapClose();
    this.route().tapClose();
  }

  /** The side panel's open kind, for the shell's on-screen checks. */
  get panelPane(): SidePanelKind | null {
    return this.sidePanel.pane;
  }

  /** The store changed while the session shows: the column follows in place. */
  paintRail(): void {
    if (!this.deps.isSessionRoute() || !this.desktopMode) {
      return;
    }
    const root = this.deps.root;
    const main = root.querySelector<HTMLElement>("#swipe-session-view");
    const railHost = main?.querySelector<HTMLElement>(":scope > .rail");
    if (!main || !railHost) {
      return;
    }
    // No back arrow on the computer layout: the way back is the logo or
    // the column's Overview entry; the rail's Back and Home left with it.
    // Collapsed, the rail column is 0 and the terminal takes the width.
    const sessionRoute = this.route();
    const collapsed = readRailCollapsed();
    main.classList.toggle("rail-collapsed", collapsed);
    railHost.innerHTML = renderDesktopColumn({
      items: this.deps.store.list(),
      exitCodeOf: (id) => this.deps.store.exitCode(id),
      openId: sessionRoute.openId,
      active: null,
      collapsed,
      connected: this.deps.isConnected(),
      nowMs: Date.now(),
    });
    wireDesktopColumn(railHost, {
      onOverview: () => this.deps.onLeaveSession(),
      onFiles: () => {
        this.sessionPane?.setPane("files");
      },
      onOpenSession: (id) => {
        if (id !== sessionRoute.openId) {
          this.deps.onOpenSession(id);
        }
      },
      onNewAgent: () => this.deps.onOpenNew(),
      onNewTerminal: () => this.deps.onNewTerminal?.() ?? this.deps.onOpenNew(),
      onToggle: (next) => {
        writeRailCollapsed(next);
        this.paintRail();
        this.refitWhenSettled(railHost);
      },
    });
  }

  /** The graphs half of the view, painted without tearing the terminal down. */
  paintGraphs(host?: HTMLElement | null): void {
    const slot =
      host ??
      (this.sidePanel.pane === "graphs"
        ? this.deps.root.querySelector<HTMLElement>("#side-panel-body")
        : this.deps.root.querySelector<HTMLElement>("#pane-graphs-list"));
    paintSessionGraphs(
      slot,
      this.deps.graphsStore,
      { onOpen: (id, name) => this.deps.onOpenGraph(id, name) },
      this.deps.getSyncView(),
    );
  }

  /** The phone Files pane's tray renders its progress rows. */
  renderPageUploads(): void {
    this.pageUploads?.render();
  }

  /** The panel Files page renders its progress rows. */
  renderPanelUploads(): void {
    this.panelUploads?.render();
  }

  /** The trays drop their rows when the session's sheets close. */
  clearPageUploads(): void {
    this.pageUploads = null;
  }

  private route(): SessionRoute {
    return this.deps.getSessionRoute();
  }

  private paneCallbacks(): SessionGraphsPaneCallbacks {
    return {
      onGraphsRequest: () => this.deps.onGraphsRequest(),
      onBack: () => this.deps.onLeaveSession(),
      onClose: () => this.route().tapClose(),
      onWebToggle: () => this.toggleWeb(),
      onWebClose: () => this.closeWeb(),
      isFilesAvailable: () => this.deps.shelf?.enabled() === true,
      hasSelection: () => this.deps.hasSelection(),
      onPaneChange: (pane) => {
        if (this.desktopMode && pane !== "session") {
          // Files and Graphs dock in the right panel on a computer; the
          // session pane (and its terminal) stays visible behind it.
          if (pane === "files" && this.deps.shelf?.enabled() !== true) {
            this.reverting = true;
            try {
              this.sessionPane?.setPane("session");
            } finally {
              this.reverting = false;
            }
            return;
          }
          // Back on the session pane first; the revert must not close the
          // panel the tab is about to toggle. The toggle replaces the other
          // kind, and the same tab closes it.
          this.reverting = true;
          try {
            this.sessionPane?.setPane("session");
          } finally {
            this.reverting = false;
          }
          this.sidePanel.toggle(pane, this.openerFor(pane));
          if (this.deps.shelf) {
            this.deps.shelf.setPageVisible(pane === "files");
            if (pane === "files") {
              this.panelUploads?.render();
            } else {
              this.route().shelfUpdated();
            }
          }
          return;
        }
        if (pane === "session" && this.desktopMode && !this.reverting) {
          this.sidePanel.close();
        }
        switchSessionPane(this.deps.root, pane);
        this.route().setPaneVisible(pane === "session");
        if (pane === "graphs") {
          this.paintGraphs();
          this.deps.onGraphsRequest();
        }
        if (this.deps.shelf) {
          this.deps.shelf.setPageVisible(pane === "files");
          if (pane === "files") {
            this.pageUploads?.render();
          } else if (pane === "session") {
            this.route().shelfUpdated();
            this.panelUploads?.render();
          }
        }
        this.sessionPane?.focusHeading(this.deps.root);
      },
    };
  }

  private refitWhenSettled(el: HTMLElement | null): void {
    let done = false;
    const refit = (): void => {
      if (done) {
        return;
      }
      done = true;
      this.route().refitTerminal();
    };
    el?.addEventListener("transitionend", refit, { once: true });
    globalThis.requestAnimationFrame(() => globalThis.setTimeout(refit, 350));
  }

  private syncPanelTabs(open: SidePanelKind | null): void {
    for (const [pane, tab] of [["session", "session"], ["graphs", "graphs"], ["files", "files"]] as const) {
      this.deps.root
        .querySelector(`#pane-tab-${tab}`)
        ?.setAttribute("aria-selected", String(open ? pane === open : pane === "session"));
    }
    this.deps.root
      .querySelector("#pane-tab-web")
      ?.setAttribute("aria-selected", String(open === "web"));
    // The computer bar's tabs follow the panel with the phone ones: the
    // Session tab reads selected while no panel shows.
    this.syncDesktopBar();
  }

  /**
   * The opener the panel hands focus back to: the bar's tab on a
   * computer, the phone tab anywhere else (the other one is hidden).
   */
  private openerFor(tab: string): HTMLElement | null {
    const root = this.deps.root;
    if (this.desktopMode) {
      return root.querySelector<HTMLElement>(`#bar-tab-${tab}`);
    }
    return root.querySelector<HTMLElement>(`#pane-tab-${tab}`);
  }

  /** The Web tab: the same side panel on phone and computer alike. */
  private toggleWeb(): void {
    if (this.sidePanel.pane === "web") {
      this.closeWeb();
      return;
    }
    this.openWeb();
  }

  private openWeb(): void {
    // The terminal stays visible and attached behind the panel, exactly
    // like the Graphs and Files tabs: back on the session pane first.
    this.reverting = true;
    try {
      this.sessionPane?.setPane("session");
    } finally {
      this.reverting = false;
    }
    if (this.desktopMode) {
      this.sidePanel.open("web", this.openerFor("web"));
      return;
    }
    // A phone has no docked panel: the same aside mounts as an overlay.
    const overlay = document.createElement("div");
    overlay.id = "web-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Web");
    this.deps.root.append(overlay);
    this.webOverlay = overlay;
    this.sidePanel.mount(overlay);
    this.sidePanel.open("web", this.openerFor("web"));
  }

  /** Closing drops the DOM and the listener, never the forward: reopening
   * resumes the same page. Only the screen's own Close ends the tunnel. */
  private closeWeb(): void {
    this.sidePanel.close();
    this.route().webView?.unmount();
    this.webOverlay?.remove();
    this.webOverlay = null;
  }

  // Shape the mounted swipe view for the computer layout: the rail spans
  // the left column, a top row holds the chrome and the notices, and a
  // body row carries the panes with the side panel docked at its right.
  // Below the breakpoint the same nodes flatten back into the phone flow.
  private mountDesktopSession(): void {
    const main = this.deps.root.querySelector<HTMLElement>("#swipe-session-view");
    if (!main || !this.desktopMode || main.querySelector(":scope > .rail")) {
      return;
    }
    const rail = document.createElement("aside");
    rail.className = "rail";
    main.prepend(rail);
    const body = document.createElement("div");
    body.className = "desktop-body";
    const panelHost = document.createElement("div");
    panelHost.id = "desktop-sidepanel";
    const panes = main.querySelector(".swipe-panes");
    const chrome = main.querySelector(".session-chrome");
    let top: HTMLElement | null = null;
    if (chrome) {
      top = document.createElement("div");
      top.className = "session-top";
      const notices = document.createElement("div");
      notices.className = "session-notices";
      chrome.before(top);
      top.append(chrome, notices);
    }
    if (panes) {
      body.append(panes, panelHost);
      if (top) {
        top.after(body);
      } else {
        main.append(body);
      }
    } else {
      main.append(panelHost);
    }
    const sessionTab = main.querySelector<HTMLElement>("#pane-tab-session");
    sessionTab?.addEventListener("click", () => {
      // The pane routing already sits on session while a panel is open, so
      // the Session tab's own pane change never fires: close it here.
      if (this.desktopMode && this.sidePanel.pane !== null) {
        this.sidePanel.close(sessionTab);
      }
    });
    this.sidePanel.mount(panelHost);
  }

  private mountPageUploads(host: HTMLElement): void {
    const shelf = this.deps.shelf;
    const attachments = this.attachments;
    const typeText = this.typeText;
    if (!shelf || !attachments || !typeText) {
      return;
    }
    this.pageUploads = mountFilesPage({
      host,
      route: this.route(),
      shelf,
      attachments,
      showSession: () => this.showSessionPane(),
      typeText,
    });
  }

  // The Files page's way back to the terminal: on a computer that means
  // closing the side panel first, since the pane routing never left
  // session while it was open.
  private showSessionPane(): void {
    this.sidePanel.close(this.openerFor("session"));
    this.sessionPane?.setPane("session");
  }
}
