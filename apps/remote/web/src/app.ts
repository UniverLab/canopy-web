// SPDX-License-Identifier: Apache-2.0
// The app shell: Sign in → Pair → Sessions → Session, with a header
// carrying the GitHub login, the host label and the connection state.
// The shell owns the views and the terminal/key-bar widgets; main.ts
// owns the relay, the peer and the frame routing. A host picker appears
// only when several hosts are paired.

import { CatalogStore } from "./catalog.js";
import { Builder } from "./builder.js";
import type { DirList } from "./dir-protocol.js";
import { renderConnBanner, renderTopbar, wireAccount, wireConnActions } from "./chrome.js";
import { syncHeaderFondo } from "./fondo.js";
import { renderHosts, renderPair, renderSignIn } from "./entry-views.js";
import type { EntryViewHooks, PairDraft } from "./entry-views.js";
import { GraphRoute } from "./graph-route.js";
import type { GraphRouteHooks } from "./graph-route.js";
import { hostPresence, hostStatusHooks, refreshHostStatus } from "./host-status.js";
import { mountMorphSlot, type RemoteIconName, type MorphSlot } from "./icons-dom.js";
import { InstallControl } from "./install-control.js";
import { MetricsRoute } from "./metrics-route.js";
import { NewDialog } from "./new-dialog.js";
import { OfflineHome, sessionListAwaited } from "./offline-home.js";
import { QuickPromptsSheet } from "./quick-prompts.js";
import { SessionMenu } from "./session-menu.js";
import { filesNavigation } from "./files-nav.js";
import { defaultDeviceLabel } from "./pairing.js";
import type { ResumableSession, ScheduledItem } from "./protocol.js";
import type { QuickPrompt } from "./protocol-quick.js";
import type { OnlineHost } from "./relay.js";
import type { SessionStore } from "./sessions.js";
import { SessionRoute } from "./session-route.js";
import { SettingsRoute } from "./settings-route.js";
import { createXtermHandle } from "./terminal.js";
import { TermCopySheet } from "./term-copy.js";
import { createAttachments, homeFilesSend } from "./attach-wiring.js";
import { SessionDesktop } from "./session-desktop.js";
import { createDesktopColumn } from "./desktop-column-hooks.js";
import { wireDesktopKeys } from "./desktop-keys.js";
import { syncSessionFilesTab, syncSessionHeader, sessionLinkIcon } from "./session-chrome.js";
import { isDesktopLayout } from "./terminal-prefs.js";
import { shellTitle } from "./titles.js";
import type { Shell, ShellCallbacks, ShellDeps } from "./shell-types.js";

export type { Shell, ShellCallbacks, ShellDeps } from "./shell-types.js";

type Route = "signin" | "pair" | "hosts" | "sessions" | "session" | "graph" | "metrics" | "settings";

export function createShell(
  root: HTMLElement,
  store: SessionStore,
  callbacks: ShellCallbacks,
  deps?: ShellDeps,
): Shell {
  const terminalFactory = deps?.terminalFactory ?? createXtermHandle;
  const shelf = deps?.shelf ?? null;
  if (typeof navigator !== "undefined" && navigator.serviceWorker?.register) {
    navigator.serviceWorker.register("/offline-sw.js", { scope: "/" }).catch(() => {});
  }
  const awaitingList = sessionListAwaited(store);
  const offlineHome = new OfflineHome({ isConnecting: awaitingList, onSync: (offline) => graphRoute.syncOffline(offline) });
  let route: Route = "signin";
  let login: string | null = null;
  let hostLabel = "";
  let hostId = "";
  let connectionState = "connecting";
  let online: OnlineHost[] = [];
  let paired: { host_id: string; label: string }[] = [];
  let draft: PairDraft = { code: "", hostId: "", label: "" };
  let pairError: string | null = null;
  let pairBusy = false;
  let signOutError: string | null = null;
  let accountOpen = false;
  // The host chip's link icon slot, remounted after every header render.
  let hostIcon: MorphSlot | null = null;

  // The catalog the host sent and the two sheets that consume it. The
  // dialogs subscribe to the store themselves while they are open.
  const catalog = deps?.catalog ?? new CatalogStore();
  const newDialog = new NewDialog(
    catalog,
    {
      onSpawn: (spawn, req) => callbacks.onSpawn(spawn, req),
      onResumableList: (req) => callbacks.onResumableList?.(req) ?? false,
      onResume: (id, req) => callbacks.onResume?.(id, req) ?? false,
      onDirList: (path, req) => callbacks.onDirList?.(path, req) ?? false,
    },
    { sessions: store, hostId },
  );
  const builder = new Builder(catalog, {
    onCompose: (draft, req) => callbacks.onCompose(draft, req),
    onSend: (draft, req) => callbacks.onSendDraft(draft, req),
    onSendTyped: (text, req) => callbacks.onSendTyped(text, req),
    onTranscribe: (req, mime, dataB64) => callbacks.onTranscribe?.(req, mime, dataB64) ?? false,
    onSchedule: (draft, fireAt, req) => callbacks.onSchedule(draft, fireAt, req),
    onScheduledList: (req) => callbacks.onScheduledList(req),
    onScheduledCancel: (scheduleId, req) => callbacks.onScheduledCancel(scheduleId, req),
  });
  const quickPrompts = new QuickPromptsSheet({
    onList: (req) => callbacks.onQuickList?.(req) ?? false,
    onPrompt: (name, req) => callbacks.onQuickPrompt?.(name, req) ?? false,
  });
  const termCopy = new TermCopySheet();
  // The session view's swipe panes: the terminal and the graphs list of
  // the same host behind one swipe. One instance across renders so the
  // current pane survives repaints; a switch toggles the panes in place
  // so the terminal DOM and buffer stay mounted while hidden.
  const graphsStore = deps?.graphs ?? null;
  // The session view's wide-window chrome (rail, side panel, pane tabs):
  // SessionDesktop owns the chrome and the pane routing behind it.
  const desktop = new SessionDesktop({
    root,
    store,
    getSessionRoute: () => sessionRoute,
    shelf,
    graphsStore,
    getSyncView: () => deps?.graphsSync?.view(),
    hasSelection: () => sessionRoute.hasSelection(),
    isSessionRoute: () => route === "session",
    onOpenSession: (id) => callbacks.onOpenSession(id),
    onLeaveSession: () => callbacks.onLeaveSession(),
    onOpenNew: () => openNew(),
    onNewTerminal: () => openNew("terminal"),
    isConnected: () => connectionState === "connected",
    onLayoutMode: () => {
      if (route === "session") {
        render();
      }
    },
    onGraphsRequest: () => callbacks.onGraphsRequest(),
    onOpenGraph: (id, name) => openGraph(id, name),
  });
  const sessionPane = desktop.createPane();
  // The New dialog opens anywhere with no route guard; the column's
  // + buttons choose the kind up front, agent or terminal.
  const openNew = (preset?: "agent" | "terminal"): void => {
    builder.close();
    newDialog.open(root, preset);
  };
  const sessionMenu = new SessionMenu(store, {
    onOpenSession: (id) => callbacks.onOpenSession(id),
    onLeaveSession: () => callbacks.onLeaveSession(),
    onNew: () => openNew(),
  });
  const closeSheets = () => {
    newDialog.close();
    builder.close();
    quickPrompts.close();
    termCopy.close();
    sessionMenu.close();
    shelf?.close();
    shelf?.closePage();
    desktop.clearPageUploads();
  };

  const snapshotDraft = () => {
    const code = root.querySelector<HTMLInputElement>("#pair-code");
    const host = root.querySelector<HTMLSelectElement>("#pair-host");
    const label = root.querySelector<HTMLInputElement>("#pair-label");
    if (code) {
      draft = { code: code.value, hostId: host?.value ?? "", label: label?.value ?? "" };
    }
  };

  const linkIcon = (): RemoteIconName => sessionLinkIcon(connectionState === "connected");

  // The chrome paints from the shell's state. Every signed-in route shares
  // the same topbar, the session route included; the user menu carries
  // Disconnect on the computer layout, the phone keeps the bar icon.
  const header = (): string =>
    renderTopbar({
      login,
      hostLabel,
      presence: hostPresence(hostId, online),
      connectionState,
      link: linkIcon(),
      signOutError,
      accountOpen,
      showDisconnect: route === "sessions",
      showInstall: installControl.showMenu(),
      metricsStrip: metricsRoute.stripHtml(),
      gearMark: settingsRoute.gearMark(),
      bell: deps?.notifications?.bell() ?? null,
    });
  const connBanner = (): string => renderConnBanner(connectionState);
  const wireConnBanner = (): void => wireConnActions(root, callbacks);

  // The three screens before a terminal exists read and change the shell's
  // state through these hooks; a pairing complaint repaints the form and a
  // pair submit clears the old error before the shell takes over.
  const entryViews: EntryViewHooks = {
    header: () => header(),
    online: () => online,
    paired: () => paired,
    draft: () => draft,
    snapshotDraft: () => snapshotDraft(),
    pairError: () => pairError,
    pairBusy: () => pairBusy,
    setPairError: (message) => {
      pairError = message;
      render();
    },
    onPair: (submit) => {
      pairError = null;
      callbacks.onPair(submit);
    },
    onConnect: (hostId) => callbacks.onConnect(hostId),
    onPairAgain: () => callbacks.onPairAgain(),
  };

  // The host chip's link icon: mounted after every render that carries the
  // header, and patched in place on a connection change.
  const mountHeaderIcon = (): void => {
    hostIcon?.destroy();
    hostIcon = null;
    const slot = root.querySelector<HTMLElement>("#conn-icon");
    if (slot !== null) {
      hostIcon = mountMorphSlot(slot, linkIcon());
    }
  };

  // A fresh screen starts clean: the last sign-out failure and the open
  // account menu belong to the screen that showed them, and a menu that
  // auto-opened over a failure must not follow the user onto the terminal.
  const beginRoute = (): void => {
    signOutError = null;
    accountOpen = false;
  };

  const openGraph = (id: string, name: string) => {
    closeSheets();
    sessionRoute.leave();
    sessionPane.teardown();
    sessionPane.reset();
    route = "graph";
    beginRoute();
    graphRoute.open(id, name);
  };

  // The install control owns the fixed entry in the header account menu
  // and the settings view's install button: both share the one kept
  // install prompt. It never waits on the host's push feature, so old
  // hosts show it too.
  const installControl = new InstallControl(root, {
    login: () => login,
    route: () => route,
    render: () => render(),
    closeAccount: () => {
      accountOpen = false;
      const details = root.querySelector<HTMLDetailsElement>("#account");
      if (details !== null) {
        details.open = false;
      }
    },
  });

  // The header banner goes home through the session-leave path; before
  // pairing there is no home to show, so it stays put.
  const goHome = (): void => {
    if (route === "session" || route === "graph" || route === "sessions" || route === "metrics" || route === "settings") {
      callbacks.onLeaveSession();
    }
  };

  // Declared rather than assigned so the entry views' hooks can call it
  // from above: a pairing complaint repaints through setPairError.
  function render(): void {
    // The view name on <body>, and the document title names the view
    // behind it.
    document.body.dataset.view = route;
    document.title = shellTitle(route, {
      homeTab: graphRoute.homeTab,
      graphName: graphRoute.displayName(),
      sessionName: sessionRoute.openName,
    });
    if (route === "signin") {
      renderSignIn(root, entryViews);
    } else if (route === "pair") {
      renderPair(root, entryViews);
    } else if (route === "hosts") {
      renderHosts(root, entryViews);
    } else if (route === "sessions") {
      graphRoute.renderSessionsRoute();
    } else if (route === "graph") {
      graphRoute.mountGraph();
    } else if (route === "metrics") {
      metricsRoute.mount();
    } else if (route === "settings") {
      settingsRoute.mount();
    } else {
      // The computer layout shares one frame: the topbar rides above the session view.
      if (root.querySelector("#swipe-session-view")) {
        syncSessionHeader(root, route === "session", isDesktopLayout(), header);
        desktop.paint();
        sessionMenu.attach(root, sessionRoute.openId);
      } else {
        const hosts = sessionPane.mount(root);
        syncSessionHeader(root, route === "session", isDesktopLayout(), header);
        desktop.mountChrome();
        sessionPane.setSessionName(sessionRoute.openName);
        sessionRoute.setHost(hosts.sessionHost);
        sessionRoute.setPaneVisible(sessionPane.pane === "session");
        if (sessionPane.pane === "session") {
          sessionRoute.render();
        }
        desktop.fillChrome(hosts);
        syncSessionFilesTab(route === "session", shelf, sessionPane);
        sessionMenu.attach(root, sessionRoute.openId);
      }
    }
    mountHeaderIcon();
    // Every route above repainted the header with innerHTML, detaching the
    // honeycomb's old host: remount the kit on the fresh one.
    syncHeaderFondo(root);
    offlineHome.setRouteActive(
      route === "sessions" || route === "signin" || route === "pair" || route === "hosts",
    );
    metricsRoute.afterRender();
    root.querySelector("#brand-home")?.addEventListener("click", () => goHome());
    deps?.notifications?.wire(root);
    // The header Disconnect icon rides the phone row only; the computer
    // layout hides it and wires the user menu's own instead.
    root.querySelector("#conn-disconnect")?.addEventListener("click", () => callbacks.onDisconnect());
    settingsRoute.wireGear();
    wireAccount(root, {
      onSignOut: () => callbacks.onSignOut(),
      onDisconnect: () => callbacks.onDisconnect(),
      onForget: () => callbacks.onForgetDevice(),
      onToggle: (open) => {
        accountOpen = open;
      },
      onInstall: () => installControl.onMenuClick(),
    });
  }

  // The home tabs, the graph route and the watch lifecycle live in the
  // graph route; the shell only lends it render() and the route setters.
  const graphHooks: GraphRouteHooks = {
    listSessions: () => store.list(), sessionsLoaded: () => store.loaded(),
    connecting: awaitingList,
    leaveStage: () => {
      offlineHome.release();
      render();
    },
    openSession: (id) => callbacks.onOpenSession(id),
    newSession: () => openNew(),
    newTerminal: () => openNew("terminal"),
    exitCodeOf: (id) => store.exitCode(id),
    render: () => render(),
    openGraph: (id, name) => openGraph(id, name),
    graphsView: () => deps?.graphsSync?.view(),
    leaveToSessions: () => {
      route = "sessions";
      beginRoute();
      render();
    },
    header: () => header(),
    banner: () => connBanner(),
    wireBanner: () => wireConnBanner(),
    connectionState: () => connectionState,
    route: () => route,
    ...hostStatusHooks(root, () => ({ login, hostId, hostLabel, online })),
  };
  const graphRoute = new GraphRoute(
    root,
    deps?.graphs ?? null,
    shelf,
    {
      onGraphsRequest: () => callbacks.onGraphsRequest(),
      onWatchGraph: (id) => callbacks.onWatchGraph(id),
      onUnwatchGraph: () => callbacks.onUnwatchGraph(),
      onGraphControl: (req, id, action) => callbacks.onGraphControl(req, id, action),
    },
    graphHooks,
  );
  offlineHome.attach(root); // after graphRoute: attach reconciles at once
  const desktopColumn = createDesktopColumn({
    route: () => route, store, connectionState: () => connectionState, openNew,
    openFilesTab: () => { graphRoute.homeTab = "files"; },
    goSessions: () => { route = "sessions"; beginRoute(); render(); },
    home: () => graphRoute, rail: () => desktop.paintRail(),
    metrics: () => metricsRoute, settings: () => settingsRoute,
  });
  const settingsRoute = new SettingsRoute(root, deps?.push ?? null, {
    header: () => header(),
    banner: () => connBanner(),
    wireBanner: () => wireConnBanner(),
    login: () => login,
    hostId: () => hostId,
    hostLabel: () => hostLabel,
    online: () => online,
    canInstall: () => installControl.canInstall(),
    install: () => installControl.install(),
    forget: () => callbacks.onForgetDevice(),
    show: () => { leaveRoute(); route = "settings"; beginRoute(); render(); },
    closed: () => { route = "sessions"; beginRoute(); render(); },
    openSession: (id) => callbacks.onOpenSession(id),
    ...desktopColumn.hooks,
  });
  const metricsRoute = new MetricsRoute(
    root,
    deps?.metrics ?? null,
    {
      onWatchMetrics: () => callbacks.onWatchMetrics?.(),
      onUnwatchMetrics: () => callbacks.onUnwatchMetrics?.(),
      onOpenMetrics: () => metricsRoute.openCurrent(route, sessionRoute.openId),
    },
    {
      openSession: (id) => callbacks.onOpenSession(id),
      showReturn: (ret) => { route = ret; beginRoute(); render(); },
      teardownSession: () => sessionRoute.teardown(),
      showMetrics: () => { closeSheets(); route = "metrics"; beginRoute(); render(); },
      chrome: () => ({
        header: header(), banner: connBanner(),
        connected: connectionState === "connected",
      }),
      route: () => route,
      ...desktopColumn.hooks,
    },
  );
  const sendText = (text: string): void => callbacks.onKeyPress(new TextEncoder().encode(text));
  const attachments = createAttachments({ route: () => sessionRoute, store, shelf, typeText: sendText, repaintFiles: () => desktop.renderPageUploads() });
  // The home Files tab has no open session: its row's Send asks which
  // admitting session takes the file through the chooser instead.
  graphHooks.filesSend = homeFilesSend({
    store,
    attachments,
    openSession: (id) => callbacks.onOpenSession(id),
    host: root,
  });
  desktop.bindFileSenders(attachments, sendText);
  const sessionRoute = new SessionRoute(
    root,
    { terminalFactory, shelf, store, catalog, attachments },
    {
      onKeyPress: (bytes) => callbacks.onKeyPress(bytes),
      onTerminalInput: (bytes) => callbacks.onTerminalInput(bytes),
      onControlSize: (cols, rows) => callbacks.onControlSize(cols, rows),
      onReleaseSize: () => callbacks.onReleaseSize(),
      onKill: (req) => callbacks.onKill(req),
      onTranscribe: (req, mime, dataB64) => callbacks.onTranscribe?.(req, mime, dataB64) ?? false,
      onTranscribeCancel: (req) => callbacks.onTranscribeCancel?.(req) ?? false,
      onLeaveSession: () => callbacks.onLeaveSession(),
      onAttach: (id) => callbacks.onAttachSession?.(id),
      onDetach: (id) => callbacks.onDetachSession?.(id),
      onTunnelSend: (data) => callbacks.onTunnelSend?.(data) ?? false,
    },
    {
      header: () => header(),
      banner: () => connBanner(),
      wireBanner: () => wireConnBanner(),
      route: () => route,
      openBuilder: () => {
        newDialog.close();
        termCopy.close();
        builder.open(root);
      },
      openQuickPrompts: () => { newDialog.close(); termCopy.close(); builder.close(); quickPrompts.open(root); },
      openCopy: (bufferText) => {
        newDialog.close();
        builder.close();
        termCopy.open(root, { bufferText });
      },
    },
  );
  graphRoute.start();
  metricsRoute.start();
  // The computer layout's keyboard: one document listener, gated on the
  // desktop layout inside, so the phone keeps its touch behavior.
  const keys = { route: () => route, store, sessionRoute, settingsRoute, graphRoute, desktopColumn, openNew, openGraph, goHome };
  const unwireDesktopKeys = wireDesktopKeys(root, keys, callbacks);

  const stopStore = store.subscribe(() => {
    if (route === "session") sessionRoute.storeUpdated(store);
    desktopColumn.repaint();
  });

  const stopShelf = shelf?.subscribe(() => {
    if (route === "sessions") {
      graphRoute.paintHome();
    } else if (route === "session") {
      // Each pane paints its own tray only while visible: the hidden
      // pane's tray keeps no stale rows behind it.
      if (sessionPane.pane === "files") {
        desktop.renderPageUploads();
      } else {
        sessionRoute.shelfUpdated();
        desktop.renderPanelUploads();
      }
      syncSessionFilesTab(route === "session", shelf, sessionPane);
    }
  });

  // The graphs half of the swipe panes repaints in place on pushes: a
  // full render would tear the session's terminal down with it.
  const stopPaneGraphs =
    graphsStore?.subscribe(() => {
      if (route === "session" && (sessionPane.pane === "graphs" || desktop.panelPane === "graphs")) {
        desktop.paintGraphs();
      }
    }) ?? null;

  // Leaving a route for a fresh one: the sheets close, the session
  // widgets go, and an open graph watch drops with the view.
  const leaveRoute = () => {
    closeSheets();
    sessionRoute.leave();
    sessionPane.teardown();
    sessionPane.reset();
    graphRoute.leave();
    settingsRoute.leave();
  };
  return {
    showSignIn(): void {
      leaveRoute();
      route = "signin";
      beginRoute();
      render();
    },
    showPair(prefillCode?: string): void {
      leaveRoute();
      route = "pair";
      pairError = null;
      pairBusy = false;
      beginRoute();
      // A host with no live socket is never preselected for pairing.
      const connectable = online.filter((host) => host.state === undefined);
      draft = {
        code: prefillCode ?? draft.code,
        hostId: connectable.length === 1 && connectable[0] ? connectable[0].host_id : draft.hostId,
        label: draft.label === "" ? defaultDeviceLabel() : draft.label,
      };
      render();
    },
    showHosts(): void {
      leaveRoute();
      route = "hosts";
      beginRoute();
      render();
    },
    showSessions(): void {
      leaveRoute();
      route = "sessions";
      beginRoute();
      render();
    },
    showSession(id: string, name: string): void {
      closeSheets();
      graphRoute.leave();
      sessionPane.reset();
      // A fresh showSession replaces the mounted session view (switching
      // sessions or clearing a one-shot spawn flash); pane switches never
      // enter here and keep #swipe-session-view alive.
      root.querySelector("#swipe-session-view")?.remove();
      sessionRoute.open(id, name);
      route = "session";
      beginRoute();
      render();
    },
    showNew(): void {
      openNew();
    },
    showBuilder(): void {
      sessionRoute.openBuilder();
    },
    setLogin(next: string | null): void {
      login = next;
      if (route !== "signin") {
        render();
      }
    },
    setHostLabel(label: string): void {
      hostLabel = label;
      if (route !== "signin") {
        render();
      }
    },
    setHostId(id: string): void {
      hostId = id;
      newDialog.setHostId(id);
    },
    setConnectionState(state: string): void {
      connectionState = state;
      offlineHome.setConnectionState(state);
      if (route === "sessions" || route === "session" || route === "graph" || route === "metrics" || route === "settings") {
        // Never a full re-render here: it would drop the terminal. Only
        // the header and the banner carry the state, so patch them in
        // place — the host chip's link icon too. The
        // chip only morphs when its meaning flips: connecting → retrying is
        // still the same crossed-out link, and must not restart the morph.
        const topbar = root.querySelector(".topbar");
        if (topbar) {
          topbar.setAttribute("data-conn", state);
        }
        const link = linkIcon();
        if (hostIcon !== null && hostIcon.name !== link) {
          hostIcon.to(link);
        }
        const main = root.querySelector("main");
        root.querySelector(".conn-banner")?.remove();
        // In the computer layout the banner joins the notices row under
        // the chrome; everywhere else it still leads the session view.
        const notices = isDesktopLayout() ? main?.querySelector(".session-notices") : null;
        const bannerHost = notices ?? main;
        if (bannerHost) {
          bannerHost.insertAdjacentHTML("afterbegin", connBanner());
          wireConnBanner();
        }
        desktopColumn.syncConnection();
        // The open session's wait (no terminal yet) hears it too, as the
        // hive's quiet line — a retry remounts under the retrying mode.
        if (route === "session") {
          sessionRoute.setLoadingStatus(state);
        }
      } else if (route !== "signin") {
        render();
      }
    },
    setOnlineHosts(hosts: OnlineHost[]): void {
      online = hosts;
      if (route === "pair") {
        snapshotDraft();
        const connectable = online.filter((host) => host.state === undefined);
        if (connectable.length === 1 && connectable[0] && draft.hostId === "") {
          draft.hostId = connectable[0].host_id;
        }
        render();
      } else if (route === "sessions") {
        refreshHostStatus(root, { login, hostId, hostLabel, online });
      } else if (route === "settings") {
        render();
      }
    },
    setPairedHosts(hosts: { host_id: string; label: string }[]): void {
      paired = hosts;
      if (route === "hosts") {
        render();
      }
    },
    setPairError(message: string | null): void {
      pairError = message;
      if (route === "pair") {
        snapshotDraft();
        render();
      }
    },
    setPairBusy(busy: boolean): void {
      pairBusy = busy;
      if (route === "pair") {
        snapshotDraft();
        render();
      }
    },
    setSignOutError(message: string | null): void {
      signOutError = message;
      if (route === "signin") {
        return;
      }
      // Patch the error slots in place: a full repaint to show one line
      // would tear the session view's terminal down with it (and reset the
      // graph view's scroll), while the user is still signed in.
      for (const el of root.querySelectorAll<HTMLElement>(".signout-error")) {
        el.textContent = message ?? "";
      }
      if (message !== null) {
        // The menu holds the only sign-out control on every view, so a
        // failure opens it rather than hiding its text.
        const details = root.querySelector<HTMLDetailsElement>("#account");
        if (details !== null && !details.open) {
          details.open = true;
        }
      }
    },
    ensureTerminal(id: string, cols: number, rows: number): void {
      sessionRoute.ensureTerminal(id, cols, rows);
    },
    sessionResized(id: string, cols: number, rows: number): void {
      sessionRoute.sessionResized(id, cols, rows);
    },
    writeTerminal(data: Uint8Array): void {
      sessionRoute.writeTerminal(data);
    },
    clearTerminal(): void {
      sessionRoute.clearTerminal();
    },
    showSessionExited(code: number): void {
      sessionRoute.showSessionExited(code);
    },
    sessionRemoved(id: string): void {
      if (route !== "session" || sessionRoute.openId !== id) {
        return;
      }
      // The list's one-shot flash must be set before the leave renders
      // it — render() is synchronous and consumes it.
      if (sessionRoute.wasKillPending()) {
        graphRoute.setListFlash("Session closed");
      }
      callbacks.onLeaveSession();
    },
    killError(req: string | null, message: string): boolean {
      return sessionRoute.killError(req, message);
    },
    graphHello(features: string[]): void {
      graphRoute.handleHello(features);
    },
    webHello(features: string[]): void {
      sessionRoute.webView?.handleHello(features);
    },
    resumeHello(features: string[]): void {
      newDialog.setHasResume(features.includes("session_resume"));
    },
    resumeList(sessions: ResumableSession[]): void {
      newDialog.handleResumable(sessions);
    },
    dirHello(features: string[]): void {
      newDialog.setHasDirList(features.includes("dir_list"));
    },
    pushHello(features: string[]): void {
      deps?.push?.handleHello(features, login !== null);
      void deps?.push?.restore(hostId);
    },
    ...filesNavigation({ sessionPane, goHome, graphRoute }),
    openGraph(id: string, name?: string): void {
      openGraph(id, name ?? id);
    },
    isGraphsOnScreen: () =>
      graphRoute.graphsOnScreen() ||
      (route === "session" && (sessionPane.pane === "graphs" || desktop.panelPane === "graphs")),
    repaintSessionsHome(): void {
      if (route === "sessions" || route === "settings") {
        render();
      }
    },
    dirList(list: DirList): void {
      newDialog.handleDirList(list);
    },
    graphControlOk(req: string): boolean {
      return graphRoute.handleControlOk(req);
    },
    graphControlError(req: string | null, message: string): boolean {
      return graphRoute.handleControlError(req, message);
    },
    sheetSpawned(req: string, id: string): void {
      const spawnName = newDialog.handleSpawned(req);
      if (spawnName === null) {
        return;
      }
      closeSheets();
      sessionRoute.setSpawnFlash("Session started");
      callbacks.onOpenSession(id, spawnName);
    },
    // The composer has no preview surface: composed text has nowhere to land.
    sheetComposed(): void {},
    // Dictation answers its own pending request: the composer whose req
    // matches fills its textarea for review.
    sheetTranscribed(req: string, text: string): void {
      builder.handleTranscribed(req, text);
      sessionRoute.handleTranscribed(req, text);
    },
    sheetScheduled(req: string, item: ScheduledItem): void {
      builder.handleScheduled(req, item);
    },
    sheetScheduledList(req: string, items: ScheduledItem[]): void {
      builder.handleScheduledList(req, items);
    },
    sheetQuickPrompts(req: string, items: QuickPrompt[]): void {
      quickPrompts.handleList(req, items);
    },
    sheetOk(req: string): void {
      if (!quickPrompts.handleOk(req)) {
        builder.handleOk(req);
      }
    },
    sheetError(message: string, req: string | null, code: string): void {
      if (!quickPrompts.handleError(message, req, code) && !sessionRoute.handleDictationError(message, req) && !builder.handleError(message, req)) {
        newDialog.handleError(message, req, code);
      }
    },
    tunnelFrames: sessionRoute.webView,
    dispose(): void {
      unwireDesktopKeys();
      desktopColumn.dispose();
      installControl.dispose();
      settingsRoute.dispose();
      offlineHome.destroy();
      graphRoute.dispose();
      metricsRoute.dispose();
      stopStore();
      stopShelf?.();
      stopPaneGraphs?.();
      closeSheets();
      desktop.dispose();
      sessionPane.teardown();
      sessionRoute.dispose();
      hostIcon?.destroy();
      hostIcon = null;
    },
  };

}
