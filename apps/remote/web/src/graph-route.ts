// SPDX-License-Identifier: Apache-2.0
// The home screen and the graph route: the Sessions | Graphs tabs, the
// sessions route that carries them (either list painted into its slot),
// the graph route's view args, and the watch lifecycle — ask `graphs`
// when the tab shows (the sync in graphs-sync.ts keeps it current), watch on open,
// unwatch on back or hide, and rewatch on show. The shell owns render()
// and the route; this module owns everything else the home screen needs,
// through hooks the shell provides. The graph view also pauses and
// continues through here: one request in flight, gated by the host's
// hello, with the refusal landing on the view's note.

import {
  HOME_HOST_IDS,
  HOME_PANE_IDS,
  desktopOverviewShell,
  overviewColumnHtml,
  paintOverviewColumn,
  wireOverviewColumn,
} from "./desktop-overview.js";
import type { OverviewColumnHooks } from "./desktop-overview.js";
import {
  HOME_TAB_KEY,
  graphColumnMarkup,
  paintGraphColumnHost,
  renderHomePanes,
  renderHomeTabSwitch,
  wireGraphColumnHost,
} from "./graph-route-shell.js";
export { HOME_TAB_KEY };
import type { GraphStore } from "./graph-store.js";
import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import { REMOTE_FOOTER } from "./footer.js";
import { icon } from "./icons-dom.js";
import { esc } from "./sheet.js";
import { isDesktopLayout } from "./terminal-prefs.js";
import { graphTitle, shellTitle } from "./titles.js";
import { attachHomeSwipe } from "./home-swipe.js";
import { disposeGraphView, renderGraphView, updateGraphView } from "./graph-view.js";
import type { GraphViewArgs } from "./graph-view.js";
import { renderGraphsList } from "./graphs-list.js";
import { renderGraphsBoard } from "./overview-board.js";
import { IDLE_SYNC_VIEW } from "./graphs-sync.js";
import type { SyncView } from "./graphs-sync.js";
import type { GraphControlAction } from "./protocol.js";
import { newReqId } from "./protocol.js";
import type { SessionItem } from "./protocol.js";
import { renderSessions } from "./sessions.js";
import type { ShelfHandle } from "./shelf-controller.js";
import type { ShelfPageSend } from "./shelf-page.js";
import { OfflineFiles } from "./offline-files.js";
import { mountUploads } from "./upload-view.js";
import type { UploadView } from "./upload-view.js";

/** The home screen's three tabs: sessions, graphs, or the files page. */
export type HomeTab = "sessions" | "graphs" | "files";


/** The page's own scroll: the home scrolls the document, not a box. */
function pageScrollTop(): number {
  return document.documentElement.scrollTop;
}

function setPageScrollTop(top: number): void {
  document.documentElement.scrollTop = top;
}

export interface GraphRouteCallbacks {
  /** Ask the host for the graphs list now (the Graphs tab shows it live). */
  onGraphsRequest: () => void;
  /** Start watching a graph: the host pushes graph_state until unwatched. */
  onWatchGraph: (id: string) => void;
  /** Stop watching: back, leaving the route, or hiding the page. */
  onUnwatchGraph: () => void;
  /**
   * Pause or continue the open graph: graph_control{req,id,action}.
   * False when nothing went out (no connection), like the kill callback.
   */
  onGraphControl: (req: string, id: string, action: GraphControlAction) => boolean;
}

export interface GraphRouteHooks {
  /** The sessions the Sessions tab lists, newest interest first. */
  listSessions: () => SessionItem[];
  /** Whether the host has answered `list` on this page yet. */
  sessionsLoaded: () => boolean;
  /**
   * True while no session list has arrived and none is shown: the connecting
   * stage stands in for the tabs (shell-owned).
   */
  connecting?: () => boolean;
  /** The stage's hive fades out and the tabs come in (shell-owned). */
  leaveStage?: () => void;
  /** Open a session from the Sessions tab (shell-owned). */
  openSession: (id: string) => void;
  /** The Terminals + button's opener, when the shell names one. */
  newTerminal?: () => void;
  /** The host-reported exit code per session, or null when unknown. */
  exitCodeOf?: (id: string) => number | null;
  /** The home Files tab row's Send button; absent hides it. */
  filesSend?: ShelfPageSend | null;
  /** Open the New dialog from the Sessions tab (shell-owned). */
  newSession: () => void;
  /** Full re-render of the current route (shell-owned). */
  render: () => void;
  /** Enter the graph route from the home tab (shell-owned teardown). */
  openGraph: (id: string, name: string) => void;
  /** Leave the graph for the sessions route (shell-owned). */
  leaveToSessions: () => void;
  header: () => string;
  banner: () => string;
  wireBanner: () => void;
  connectionState: () => string;
  /** The shell's current route name ("sessions", "graph", …). */
  route: () => string;
  /** The Graphs list's sync dot state (shell-owned); idle without it. */
  graphsView?: () => SyncView | undefined;
  /** The expired-sign-in notice slot above the session list. */
  expiredHtml?: () => string;
  /** Wire the expired notice's copy button after the home paints. */
  wireExpired?: () => void;
}

export class GraphRoute {
  /** The home tab showing now; it persists between visits and reloads. */
  homeTab: HomeTab = GraphRoute.storedTab();
  /** The open graph: its id drives watch/unwatch, its name the header. */
  private graphId: string | null = null;
  private graphName = "";
  private readonly root: HTMLElement;
  private readonly graphs: GraphStore | null;
  private readonly shelf: ShelfHandle | null;
  private readonly callbacks: GraphRouteCallbacks;
  private readonly hooks: GraphRouteHooks;
  private stopStore: (() => void) | null = null;
  // A one-shot confirmation the next sessions render shows once, like
  // the session view's spawn flash: set by the shell, consumed by paint.
  private listFlash: string | null = null;
  /** The host speaks graph_control: hello carried it for this device. */
  private canControl = false;
  /** The pause/continue req in flight; its ok or error re-enables. */
  private pendingReq: string | null = null;
  /** The last control refusal, on the view's note until a success. */
  private controlError: string | null = null;
  /** The Files tab's upload tray, mounted with the page. */
  private filesUploads: UploadView | null = null;
  /** The connecting stage stood in for the tabs at the last paint. */
  private stageShown = false;
  // The tactile loading hive on the graph stage, while the watch reply's
  // drawing is still on its way. Its quiet line carries the watch state.
  private hive: HiveLoadingHandle | null = null;
  /** The home's swipe between its panes, re-attached on every paint of the route. */
  private disposeHomeSwipe: (() => void) | null = null;
  /** The page scroll each home tab left at, restored when the tab returns. */
  private readonly tabScroll = new Map<HomeTab, number>();
  /** The stage's Files tab: the cached shelf while offline, before any list. */
  private readonly offlineFiles: OfflineFiles;

  constructor(
    root: HTMLElement,
    graphs: GraphStore | null,
    shelf: ShelfHandle | null,
    callbacks: GraphRouteCallbacks,
    hooks: GraphRouteHooks,
  ) {
    this.root = root;
    this.graphs = graphs;
    this.shelf = shelf;
    this.callbacks = callbacks;
    this.hooks = hooks;
    this.offlineFiles = new OfflineFiles({
      root,
      shelf,
      connecting: () => this.hooks.connecting?.() === true,
    });
  }

  /** The connection went offline or back online: the stage's Files tab follows. */
  syncOffline(offline: boolean): void {
    this.offlineFiles.sync(offline);
  }

  /** The tab the home shows: Files needs the shelf, the rest always show. */
  private effectiveTab(): HomeTab {
    if (this.homeTab === "files" && !this.filesTabVisible()) {
      return "sessions";
    }
    return this.homeTab;
  }

  private filesTabVisible(): boolean {
    return this.shelf?.enabled() === true;
  }

  /** Read the persisted home tab; anything unknown falls back to sessions. */
  private static storedTab(): HomeTab {
    try {
      const stored = globalThis.localStorage?.getItem(HOME_TAB_KEY);
      if (stored === "sessions" || stored === "graphs" || stored === "files") {
        return stored;
      }
    } catch {
      // A blocked store keeps the default tab only.
    }
    return "sessions";
  }

  /**
   * True on the computer layout: the home shows Overview (Sessions and
   * Graphs side by side) and Files instead of the three phone tabs.
   */
  private desktopOverview(): boolean {
    return isDesktopLayout();
  }

  /** The phone's three-way switch: the selected tab carries the accent border. */
  tabSwitchHtml(): string {
    return renderHomeTabSwitch({
      tab: this.effectiveTab(),
      filesVisible: this.filesTabVisible(),
      unseen: this.shelf?.unseenTotal() ?? 0,
    });
  }

  wireTabSwitch(): void {
    for (const button of this.root.querySelectorAll<HTMLButtonElement>("[data-tab]")) {
      button.addEventListener("click", () => {
        const tab = button.getAttribute("data-tab");
        if (tab === "sessions" || tab === "graphs" || tab === "files") {
          this.selectHomeTab(tab);
        }
      });
    }
  }

  /**
   * Show another home tab in place: the tap and the swipe both land here.
   * No full render: the section flips, its list paints, the choice persists
   * and the page scroll the tab left comes back.
   */
  selectHomeTab(tab: HomeTab): void {
    if (tab === this.homeTab || (tab === "files" && !this.filesTabVisible())) {
      return;
    }
    const leaving = this.homeTab;
    this.tabScroll.set(leaving, pageScrollTop());
    this.homeTab = tab;
    try {
      globalThis.localStorage?.setItem(HOME_TAB_KEY, tab);
    } catch {
      // A full or blocked store keeps the session's tab only.
    }
    if (leaving === "files") {
      this.shelf?.closePage();
      this.filesUploads = null;
    }
    this.showHomePane(tab);
    // The title names the home tab, so it follows the switch as render() would.
    document.title = shellTitle("sessions", { homeTab: tab, graphName: "", sessionName: "" });
    this.paintHome();
    setPageScrollTop(this.tabScroll.get(tab) ?? 0);
    if (tab === "graphs" || (this.desktopOverview() && tab !== "files")) {
      this.graphsTabShown();
    }
  }

  /** The Graphs list came on screen: ask the host for it at once. */
  graphsTabShown(): void {
    this.callbacks.onGraphsRequest();
  }

  /** Whether the home's Graphs tab is the visible pane on a visible route. */
  graphsOnScreen(): boolean {
    return (
      this.hooks.route() === "sessions" &&
      (this.homeTab === "graphs" || (this.desktopOverview() && this.homeTab !== "files"))
    );
  }

  /** Flip the visible section, the row's pane name and the tab selection. */
  private showHomePane(tab: HomeTab): void {
    if (this.desktopOverview()) {
      // Overview shows Sessions and Graphs together; only Files flips.
      this.root.querySelector(".swipe-panes")?.setAttribute("data-pane", tab === "files" ? "files" : "sessions");
      const overview = this.root.querySelector<HTMLElement>("#home-pane-overview");
      if (overview) {
        overview.hidden = tab === "files";
      }
      const files = this.root.querySelector<HTMLElement>(`#${HOME_PANE_IDS["files"]}`);
      if (files) {
        files.hidden = tab !== "files";
      }
      for (const button of this.root.querySelectorAll<HTMLElement>("[data-tab]")) {
        const name = button.getAttribute("data-tab");
        button.setAttribute(
          "aria-selected",
          String(name === "files" ? tab === "files" : tab !== "files"),
        );
      }
      return;
    }
    this.root.querySelector(".swipe-panes")?.setAttribute("data-pane", tab);
    for (const pane of ["files", "sessions", "graphs"] as const) {
      const section = this.root.querySelector<HTMLElement>(`#${HOME_PANE_IDS[pane]}`);
      if (section) {
        section.hidden = pane !== tab;
      }
    }
    for (const button of this.root.querySelectorAll<HTMLElement>("[data-tab]")) {
      button.setAttribute("aria-selected", String(button.getAttribute("data-tab") === tab));
    }
  }

  /** The one-shot confirmation the next sessions render shows once. */
  setListFlash(text: string): void {
    this.listFlash = text;
  }

  renderSessionsRoute(): void {
    const flash = this.listFlash;
    this.listFlash = null;
    if (this.effectiveTab() !== "files") {
      this.shelf?.closePage();
      this.filesUploads = null;
    }
    this.disposeHomeSwipe?.();
    this.disposeHomeSwipe = null;
    this.stageShown = this.hooks.connecting?.() === true;
    const desktop = this.desktopOverview();
    const flashHtml =
      flash === null ? "" : `<p class="flash-ok" role="status">${icon("check")}<span>${esc(flash)}</span></p>`;
    const banner = this.hooks.banner();
    const expired = this.hooks.expiredHtml?.() ?? "";
    if (this.stageShown) {
      // No list yet: one hive takes the area below the header, no tabs.
      const panes =
        `<div id="offline-files-tabs"></div>` +
        `<div id="offline-hive" class="home-stage"></div>` +
        `<section id="home-pane-files-offline" aria-label="Files" hidden><div id="offline-files-host"></div></section>`;
      this.root.innerHTML = desktop
        ? desktopOverviewShell({
            header: this.hooks.header(),
            banner,
            flash: flashHtml,
            expired,
            column: overviewColumnHtml(this.columnHooks()),
            panes,
          })
        : `${this.hooks.header()}<main class="sessions">${banner}${flashHtml}${expired}${panes}</main>${REMOTE_FOOTER}`;
      this.hooks.wireBanner();
      if (desktop) this.wireColumn();
      this.hooks.wireExpired?.();
      this.offlineFiles.refresh();
      return;
    }
    // The side column owns navigation on desktop, so the tab switch stays a phone control.
    this.root.innerHTML = desktop
      ? desktopOverviewShell({
          header: this.hooks.header(),
          banner,
          flash: flashHtml,
          expired,
          column: overviewColumnHtml(this.columnHooks()),
          panes: this.homePanesHtml(),
        })
      : `${this.hooks.header()}<main class="sessions">${banner}${this.tabSwitchHtml()}${flashHtml}${expired}<div id="offline-hive"></div>${this.homePanesHtml()}</main>${REMOTE_FOOTER}`;
    this.hooks.wireBanner();
    if (desktop) this.wireColumn();
    else this.wireTabSwitch();
    this.attachHomeSwipeRow();
    this.paintHome();
    this.hooks.wireExpired?.();
    // Showing the Graphs tab asks the host for the list — on a tab click,
    // on the way back from a graph, or on landing here with the tab
    // already up; the sync keeps it current while it stays on screen.
    // The desktop Overview shows Graphs too, so it asks as well.
    if (this.homeTab === "graphs" || (this.desktopOverview() && this.homeTab !== "files")) {
      this.graphsTabShown();
    }
  }

  /**
   * The home's three panes in one swipe row: each section holds its
   * tab's list host, and only the shown tab's section is visible.
   */
  private homePanesHtml(): string {
    return renderHomePanes({
      desktop: this.desktopOverview(),
      tab: this.effectiveTab(),
      filesVisible: this.filesTabVisible(),
    });
  }

  /** The home's swipe rides the panes row; the disposer is kept for the next paint. */
  private attachHomeSwipeRow(): void {
    const row = this.root.querySelector<HTMLElement>(".swipe-panes");
    this.disposeHomeSwipe = row
      ? attachHomeSwipe(row, (tab) => this.selectHomeTab(tab), () => this.filesTabVisible())
      : null;
  }

  /** Paint the Graphs list (or desktop board) into its host, wherever it is mounted. */
  private paintGraphsList(): void {
    const slot = this.root.querySelector<HTMLElement>(`#${HOME_HOST_IDS["graphs"]}`);
    if (!slot) {
      return;
    }
    const items = this.graphs?.list() ?? [];
    const callbacks = { onOpen: (id: string, name: string) => this.hooks.openGraph(id, name) };
    const loaded = (this.graphs?.hasListed() || this.graphs?.hasCachedList()) === true;
    const view = this.hooks.graphsView?.() ?? IDLE_SYNC_VIEW;
    if (this.desktopOverview()) {
      renderGraphsBoard(slot, items, callbacks, loaded, view);
    } else {
      renderGraphsList(slot, items, callbacks, loaded, view);
    }
    this.syncHomeFilesBadge();
  }

  /** The column reads this route: entries flip tabs, cards open sessions. */
  private columnHooks(): OverviewColumnHooks {
    return {
      ...this.hooks,
      filesActive: () => this.effectiveTab() === "files",
      showOverview: () => {
        if (this.effectiveTab() === "files") this.selectHomeTab("sessions");
      },
      showFiles: () => this.selectHomeTab("files"),
    };
  }

  private wireColumn(): void {
    const host = this.root.querySelector("#desktop-column-host");
    if (host) {
      wireOverviewColumn(host, this.columnHooks(), () => this.paintColumn());
    }
  }

  /** Repaint the mounted column in place, keeping the lists where they are. */
  private paintColumn(): void {
    paintOverviewColumn(this.root, this.columnHooks());
  }

  /** Repaint any mounted column (home stage, Overview, or graph) without touching lists. */
  repaintColumns(): void {
    if (this.desktopOverview()) {
      paintOverviewColumn(this.root, this.columnHooks());
    }
    this.paintGraphColumn();
  }

  /** Whichever home tab is up gets its list painted into its host. */
  paintHome(): void {
    if (this.stageShown && this.hooks.connecting?.() !== true) {
      // The first list arrived: the stage fades out and the tabs come in.
      this.stageShown = false;
      if (this.offlineFiles.takeSelected()) {
        // Files was up on the stage: the full home lands on it when it can show.
        this.homeTab = "files";
      }
      this.hooks.leaveStage?.();
      return;
    }
    if (this.stageShown) {
      return;
    }
    // The column follows every list paint: cards, ages and statuses.
    this.paintColumn();
    const tab = this.effectiveTab();
    if (this.desktopOverview() && tab !== "files") {
      // Overview shows the graphs board only; sessions live in the side column.
      this.paintGraphsList();
      this.syncHomeFilesBadge();
      return;
    }
    const slot = this.root.querySelector<HTMLElement>(`#${HOME_HOST_IDS[tab]}`);
    if (!slot) {
      return;
    }
    if (tab === "sessions") {
      this.renderSessionsList(slot);
      this.syncHomeFilesBadge();
      return;
    }
    if (tab === "graphs") {
      this.paintGraphsList();
      return;
    }
    this.paintFiles(slot);
  }

  private renderSessionsList(slot: HTMLElement): void {
    // On the computer Overview the Sessions column carries its own title,
    // next to the Graphs column's one; the phone tab keeps none, since
    // the tab above already says Sessions.
    renderSessions(
      slot,
      this.hooks.listSessions(),
      Date.now(),
      {
        onOpen: (id) => this.hooks.openSession(id),
        onNew: () => this.hooks.newSession(),
      },
      undefined,
      this.hooks.sessionsLoaded(),
      false,
      this.desktopOverview(),
    );
  }

  /** The Files tab: the union shelf as a page, with the upload tray. */
  private paintFiles(slot: HTMLElement): void {
    const shelf = this.shelf;
    if (!shelf) {
      return;
    }
    if (slot.querySelector(".shelf-page") === null) {
      slot.replaceChildren();
      shelf.mountPage(slot, () => null, undefined, this.hooks.filesSend ?? null);
      this.filesUploads =
        mountUploads({
          root: slot,
          shelf,
          sessionId: () => null,
          origin: "files",
          typeText: () => {},
        });
      shelf.setPageVisible(true);
    }
    this.filesUploads?.render();
    this.syncHomeFilesBadge();
  }

  /** The Files tab's unseen badge follows the shelf in place. */
  private syncHomeFilesBadge(): void {
    const badge = this.root.querySelector<HTMLElement>("#home-files-badge");
    if (!badge) {
      return;
    }
    const unseen = this.shelf?.unseenTotal() ?? 0;
    badge.hidden = unseen === 0;
    badge.textContent = unseen === 0 ? "" : String(unseen);
  }

  /** Open the graph view: the watch follows the mount, the pushes repaint. */
  open(id: string, name: string): void {
    this.graphId = id;
    this.graphName = name;
    this.hooks.render();
    this.callbacks.onWatchGraph(id);
  }

  /** Back to the home tab, which re-asks for the list it is showing. */
  back(): void {
    this.leave();
    this.hooks.leaveToSessions();
  }

  /** Leaving the graph for anywhere else: drop the watch, forget the ids. */
  leave(): void {
    this.dropHive();
    disposeGraphView();
    // A refused pause never follows the view home; the flag is per
    // connection, so it stays for the next graph on this host.
    this.pendingReq = null;
    this.controlError = null;
    if (this.graphId === null) {
      return;
    }
    this.graphId = null;
    this.graphName = "";
    this.callbacks.onUnwatchGraph();
  }

  /**
   * Ask the host to pause or continue the open graph: one request in
   * flight, the button disabled until its ok or error lands. Pause takes
   * no confirmation: it is reversible and the running node finishes first.
   */
  requestControl(action: GraphControlAction): void {
    if (this.graphId === null || !this.canControl || this.pendingReq !== null) {
      return;
    }
    // Set before the send: a fast host answers ok and pushes the new
    // state synchronously, and the reply must find its req.
    const req = newReqId();
    this.pendingReq = req;
    if (!this.callbacks.onGraphControl(req, this.graphId, action)) {
      this.pendingReq = null;
      this.controlError = "Not connected";
    }
    this.repaintControl();
  }

  /**
   * True when the ok answered the pending pause/continue: the next
   * successful action clears the note, and the push repaints the button.
   */
  handleControlOk(req: string): boolean {
    if (this.pendingReq === null || req !== this.pendingReq) {
      return false;
    }
    this.pendingReq = null;
    this.controlError = null;
    this.repaintControl();
    return true;
  }

  /**
   * True when the error answered the pending pause/continue — or refused
   * a control the view no longer tracks: either way its message lands on
   * the view's note while a graph is open, never as a dialog.
   */
  handleControlError(req: string | null, message: string): boolean {
    if (this.graphId === null) {
      return false;
    }
    if (this.pendingReq !== null && req === this.pendingReq) {
      this.pendingReq = null;
    }
    this.controlError = message;
    this.repaintControl();
    return true;
  }

  /**
   * The greeting carries what the host speaks: graph_control gates the
   * button, and a fresh connection forgets the old one's request. A
   * reconnect to an older host drops the button with the flag.
   */
  handleHello(features: string[]): void {
    this.canControl = features.includes("graph_control");
    this.pendingReq = null;
    this.controlError = null;
    this.repaintControl();
  }

  /** Repaint the mounted graph view in place, if it is up. */
  private repaintControl(): void {
    if (this.hooks.route() === "graph" && this.graphId !== null) {
      updateGraphView(this.root, this.args());
    }
  }

  /** The open graph's display name: the watched summary's, else the row's. */
  displayName(): string {
    return this.graphs?.currentSummary()?.name || this.graphName;
  }

  private graphColumnDeps() {
    return {
      desktop: this.desktopOverview(),
      listSessions: this.hooks.listSessions,
      exitCodeOf: this.hooks.exitCodeOf,
      connectionState: this.hooks.connectionState,
      onOverview: () => this.back(),
      onFiles: () => { this.homeTab = "files"; },
      onOpenSession: (id: string) => this.hooks.openSession(id),
      onNewAgent: () => this.hooks.newSession(),
      onNewTerminal: () => this.hooks.newTerminal?.() ?? this.hooks.newSession(),
    };
  }

  /** Repaint the graph screen's column in place (cards, ages, statuses). */
  paintGraphColumn(): void {
    paintGraphColumnHost(this.root, this.hooks.route() === "graph", this.graphColumnDeps());
  }

  args(): GraphViewArgs {
    const summary = this.graphs?.currentSummary() ?? null;
    // Until the watch's reply, the held drawing is last visit's: its live
    // node colours stay out, and the view says it is updating.
    const confirmed = this.graphs?.isConfirmed() ?? true;
    return {
      header: this.hooks.header(),
      banner: this.hooks.banner(),
      column: graphColumnMarkup(this.graphColumnDeps()),
      id: this.graphId ?? "",
      name: this.displayName(),
      summary,
      doc: this.graphs?.currentDoc() ?? null,
      state: confirmed ? (this.graphs?.currentState() ?? null) : null,
      updating: !confirmed,
      receivedAt: this.graphs?.lastReceivedAt() ?? null,
      watchError: this.graphs?.watchError() ?? null,
      connected: this.hooks.connectionState() === "connected",
      canControl: this.canControl,
      controlPending: this.pendingReq !== null,
      controlError: this.controlError,
      onControl: (action) => this.requestControl(action),
      onBack: () => this.back(),
    };
  }

  mountGraph(): void {
    renderGraphView(this.root, this.args());
    wireGraphColumnHost(this.root, this.graphColumnDeps(), () => this.paintGraphColumn());
    this.syncHive();
  }

  /** After a connection patch, the graph view's disconnect note follows. */
  syncConnection(): void {
    if (this.hooks.route() === "graph") {
      updateGraphView(this.root, this.args());
      this.paintGraphColumn();
      this.syncHive();
    }
  }

  /**
   * Hold the stage with the tactile hive until the drawing lands: a live
   * viewer (or a watch error, which paintStage already voices) ends the
   * wait. Repaints replace the stage's DOM, so a detached hive is dropped
   * and remounted rather than left to leak.
   */
  private syncHive(): void {
    const stage = this.root.querySelector<HTMLElement>("#graph-stage");
    if (stage === null || this.hooks.route() !== "graph") {
      this.dropHive();
      return;
    }
    // A live drawing, an unreadable drawing, or a refused watch already
    // speaks for itself: the hive only replaces the wordless wait.
    if (stage.querySelector("figure.plate") !== null) {
      this.dropHive();
      return;
    }
    const wait = stage.querySelector(".graph-wait");
    if (wait !== null && wait.textContent !== "Waiting for the drawing…") {
      this.dropHive();
      return;
    }
    if (stage.querySelector(".hive-loading") !== null && this.hive !== null) {
      return;
    }
    this.dropHive();
    wait?.remove();
    const detail = this.graphs?.watchError() ?? "Loading graph";
    this.hive = mountHiveLoading(stage, { initialStatus: detail, mode: "graphs" });
  }

  private dropHive(): void {
    this.hive?.destroy();
    this.hive = null;
  }

  /** The store subscription and the hide hook. */
  start(): void {
    // The graph store feeds both the tab's list and the open graph view;
    // the view repaints in place, so pushes never disturb the view.
    this.stopStore = this.graphs?.subscribe(() => {
      if (this.hooks.route() === "sessions") {
        if (this.homeTab === "graphs" || (this.desktopOverview() && this.homeTab !== "files")) {
          this.paintHome();
        }
      } else if (this.hooks.route() === "graph") {
        updateGraphView(this.root, this.args());
        this.paintGraphColumn();
        // A push rewrites the stage's DOM: re-hold it with the hive until
        // the drawing lands, or drop the hive once it has.
        this.syncHive();
        // The push repaints in place, so the shell's render never runs:
        // the title follows the watched summary's name itself.
        document.title = graphTitle(this.displayName());
      }
    }) ?? null;
    globalThis.document.addEventListener("visibilitychange", this.onVisibility);
  }

  // Hiding the page drops the watch; showing it again (still on the graph)
  // re-sends it. Anything else keeps watching through the hide.
  private readonly onVisibility = (): void => {
    if (this.hooks.route() !== "graph" || this.graphId === null) {
      return;
    }
    if (globalThis.document.hidden) {
      this.callbacks.onUnwatchGraph();
    } else {
      this.callbacks.onWatchGraph(this.graphId);
    }
  };

  dispose(): void {
    this.dropHive();
    globalThis.document.removeEventListener("visibilitychange", this.onVisibility);
    this.stopStore?.();
    this.stopStore = null;
  }
}
