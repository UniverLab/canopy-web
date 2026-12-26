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
import { hostStatusHooks, refreshHostStatus } from "./host-status.js";
import { mountMorphSlot, type RemoteIconName, type MorphSlot } from "./icons-dom.js";
import { InstallControl } from "./install-control.js";
import { MetricsRoute } from "./metrics-route.js";
import { NewDialog } from "./new-dialog.js";
import { OfflineHome, sessionListAwaited } from "./offline-home.js";
import { QuickPromptsSheet } from "./quick-prompts.js";
import { SessionMenu } from "./session-menu.js";
import { SessionGraphsPane, type SessionGraphsPaneCallbacks } from "./session-graphs-pane.js";
import { switchSessionPane } from "./session-pane-switch.js";
import { paintSessionGraphs } from "./session-graphs-paint.js";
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
import { sessionAttach } from "./session-attach.js";
import { mountUploads } from "./upload-view.js";
import type { UploadView } from "./upload-view.js";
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
  const sessionPaneCallbacks: SessionGraphsPaneCallbacks = {
    onGraphsRequest: () => callbacks.onGraphsRequest(),
    onBack: () => callbacks.onLeaveSession(),
    onClose: () => sessionRoute.tapClose(),
    isFilesAvailable: () => shelf?.enabled() === true,
    onPaneChange: (pane) => {
      switchSessionPane(root, pane);
      sessionRoute.setPaneVisible(pane === "session");
      if (pane === "graphs") {
        paintPaneGraphs();
        callbacks.onGraphsRequest();
      }
      if (shelf) {
        shelf.setPageVisible(pane === "files");
        if (pane === "files") {
          pageUploads?.render();
        } else if (pane === "session") {
          sessionRoute.shelfUpdated();
        }
      }
      sessionPane.focusHeading(root);
    },
  };
  const sessionPane = new SessionGraphsPane(sessionPaneCallbacks);
  // The Files pane's upload tray: progress rows for uploads started from
  // the page, targeting the open session like the session pane's own.
  let pageUploads: UploadView | null = null;
  // The graphs half of the swipe panes, painted in place: a full render would tear the terminal down.
  const paintPaneGraphs = (host?: HTMLElement | null): void =>
    paintSessionGraphs(host ?? root.querySelector<HTMLElement>("#pane-graphs-list"), graphsStore,
      { onOpen: (id, name) => openGraph(id, name) }, deps?.graphsSync?.view());
  // The New dialog opens from the sessions home and from the session
  // menu alike: no route guard, so it works while a session is open.
  const openNew = () => {
    builder.close();
    newDialog.open(root);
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
    pageUploads = null;
  };

  /** The in-session Files tab's badge follows the shelf in place. */
  const syncSessionFilesTab = (): void => {
    if (route !== "session" || !shelf) {
      return;
    }
    sessionPane.syncFilesTab(shelf.unseenTotal(), shelf.enabled());
  };

  const snapshotDraft = () => {
    const code = root.querySelector<HTMLInputElement>("#pair-code");
    const host = root.querySelector<HTMLSelectElement>("#pair-host");
    const label = root.querySelector<HTMLInputElement>("#pair-label");
    if (code) {
      draft = { code: code.value, hostId: host?.value ?? "", label: label?.value ?? "" };
    }
  };

  // A live link is the wifi arc; anything else (connecting, retrying,
  // failed) is the crossed-out one.
  const linkIcon = (): RemoteIconName => (connectionState === "connected" ? "wifi" : "wifiOff");

  // The chrome paints from the shell's state: the topbar, the banner and
  // the pair form's host options. Disconnect rides the header beside the
  // host chip on exactly one route: the sessions home it always sat on.
  const header = (): string =>
    renderTopbar({
      login,
      hostLabel,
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
      // Full screen: the session view carries no header, so the hamburger
      // the route rendered wires to the menu here. The view is three swipe
      // panes (the terminal, the graphs list, the files page): mount once
      // so repaints and pane switches never tear the terminal down.
      if (root.querySelector("#swipe-session-view")) {
        paintPaneGraphs();
        sessionMenu.attach(root, sessionRoute.openId);
      } else {
        const hosts = sessionPane.mount(root);
        sessionPane.setSessionName(sessionRoute.openName);
        sessionRoute.setHost(hosts.sessionHost);
        sessionRoute.setPaneVisible(sessionPane.pane === "session");
        if (sessionPane.pane === "session") {
          sessionRoute.render();
        }
        // The spawn flash belongs to the fullscreen view, not the pane
        // body: lift it above the panes so it stays a direct child of
        // the session view.
        const swipeView = root.querySelector<HTMLElement>("#swipe-session-view");
        const spawnFlash = hosts.sessionHost.querySelector<HTMLElement>(".flash-ok");
        if (swipeView && spawnFlash && spawnFlash.parentElement !== swipeView) {
          swipeView.prepend(spawnFlash);
        }
        paintPaneGraphs(hosts.graphsHost);
        if (shelf) {
          const typeText = (text: string): void => callbacks.onKeyPress(new TextEncoder().encode(text));
          const attach = sessionAttach({ route: sessionRoute, store, typeText, showSession: () => sessionPane.setPane("session") });
          shelf.mountPage(hosts.filesHost, () => sessionRoute.openId, attach);
          pageUploads = mountUploads({ root: hosts.filesHost, shelf, sessionId: () => sessionRoute.openId, typeText });
          syncSessionFilesTab();
        }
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
    // The header Disconnect, present on the sessions route only; the
    // detach it runs is the same one the old bottom button ran.
    root.querySelector("#conn-disconnect")?.addEventListener("click", () => callbacks.onDisconnect());
    settingsRoute.wireGear();
    wireAccount(root, {
      onSignOut: () => callbacks.onSignOut(),
      onForget: () => callbacks.onForgetDevice(),
      onToggle: (open) => {
        accountOpen = open;
      },
      onInstall: () => installControl.onMenuClick(),
    });
  }

  // The home tabs, the graph route and the watch lifecycle live in the
  // graph route; the shell only lends it render() and the route setters.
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
    {
      listSessions: () => store.list(), sessionsLoaded: () => store.loaded(),
      connecting: awaitingList,
      leaveStage: () => {
        offlineHome.release();
        render();
      },
      notifies: () => store.notifies,
      openSession: (id) => callbacks.onOpenSession(id),
      newSession: () => openNew(),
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
    },
  );
  offlineHome.attach(root); // after graphRoute: attach reconciles at once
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
    show: () => { leaveRoute(); route = "settings"; beginRoute(); render(); },
    closed: () => { route = "sessions"; beginRoute(); render(); },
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
    },
  );
  const sessionRoute = new SessionRoute(
    root,
    { terminalFactory, shelf, store, catalog },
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
  // The swipe reads the live selection: assigned here, read when a pane
  // mounts, so the route exists before the first gesture does.
  sessionPaneCallbacks.hasSelection = () => sessionRoute.hasSelection();
  graphRoute.start();
  metricsRoute.start();

  const stopStore = store.subscribe(() => {
    if (route === "sessions") {
      graphRoute.paintHome();
    } else if (route === "session") {
      sessionRoute.storeUpdated(store);
    }
  });

  const stopShelf = shelf?.subscribe(() => {
    if (route === "sessions") {
      graphRoute.paintHome();
    } else if (route === "session") {
      // Each pane paints its own tray only while visible: the hidden
      // pane's tray keeps no stale rows behind it.
      if (sessionPane.pane === "files") {
        pageUploads?.render();
      } else {
        sessionRoute.shelfUpdated();
      }
      syncSessionFilesTab();
    }
  });

  // The graphs half of the swipe panes repaints in place on pushes: a
  // full render would tear the session's terminal down with it.
  const stopPaneGraphs =
    graphsStore?.subscribe(() => {
      if (route === "session" && sessionPane.pane === "graphs") {
        paintPaneGraphs();
      }
    }) ?? null;

  // The "Ns ago" labels go stale; refresh them while Sessions is visible.
  const ticker = globalThis.setInterval(() => {
    if (route === "sessions") {
      graphRoute.paintHome();
    }
  }, 15000);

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
      // A host whose sign-in expired is never preselected for pairing.
      const connectable = online.filter((host) => host.state !== "needs_login");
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
      store.clearNotify(id);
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
      if (route === "sessions" || route === "session" || route === "graph" || route === "metrics") {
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
        if (main) {
          main.insertAdjacentHTML("afterbegin", connBanner());
          wireConnBanner();
        }
        // The disconnect note hangs on the connection, not the frames.
        graphRoute.syncConnection();
        metricsRoute.syncConnection();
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
        const connectable = online.filter((host) => host.state !== "needs_login");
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
    isGraphsOnScreen: () => graphRoute.graphsOnScreen() || (route === "session" && sessionPane.pane === "graphs"),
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
    dispose(): void {
      globalThis.clearInterval(ticker);
      installControl.dispose();
      settingsRoute.dispose();
      offlineHome.destroy();
      graphRoute.dispose();
      metricsRoute.dispose();
      stopStore();
      stopShelf?.();
      stopPaneGraphs?.();
      closeSheets();
      sessionPane.teardown();
      sessionRoute.dispose();
      hostIcon?.destroy();
      hostIcon = null;
    },
  };

}
