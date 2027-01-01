// SPDX-License-Identifier: Apache-2.0
// Browser entry point: auth check, device key, relay socket, pairing,
// and the reconnecting host connection behind the session shell. Joined
// snapshots feed the open session; every other protocol frame is routed
// to the session store, the catalog cache, or a sheet.

import "./install-early.js";
import { createShell } from "./app.js";
import type { Shell } from "./app.js";
import { createUpdateWatcher, hasUnsentDraft, showUpdateNotice } from "./app-update.js";
import { onComposerChange } from "./builder-composer.js";
import {
  armSessionExpiredNotice,
  clearSessionHint,
  fetchIdentity,
  fetchLogin,
  sessionHinted,
  signOut,
} from "./auth.js";
import { CatalogStore } from "./catalog.js";
import { createChannelHandler } from "./channel.js";
import { generateDeviceKey } from "./crypto.js";
import type { DeviceKey } from "./crypto.js";
import {
  redirectUnknownRoute,
  rememberOwnerPairReturn,
  resumeGuestReturn,
  resumeOwnerPairReturn,
} from "./entry-path.js";
import { graphCache } from "./graph-cache.js";
import { GraphStore } from "./graph-store.js";
import { GraphsSync } from "./graphs-sync.js";
import { patchSyncDot } from "./graphs-sync-dot.js";
import { buildDirList } from "./dir-protocol.js";
import { MetricsStore } from "./metrics-store.js";
import {
  buildCatalog,
  buildCompose,
  buildGraphControl,
  buildList,
  buildResumableList,
  buildSessionResume,
  buildSpawn,
  newReqId,
} from "./protocol.js";
import { runPairing } from "./pairing.js";
import { PushController } from "./push.js";
import { NotificationCentre } from "./notification-centre.js";
import { FileOpen, openNotificationItem } from "./notification-open.js";
import { ConnectionManager } from "./reconnect.js";
import { RelayKeepalive } from "./keepalive.js";
import { RelaySocket, SESSION_EXPIRED_CLOSE_CODE, defaultRelayUrl, parseHostsList } from "./relay.js";
import { createFrameRouter } from "./router.js";
import type { OnlineHost } from "./relay.js";
import { SessionController } from "./session.js";
import { ShelfController } from "./shelf-controller.js";
import { openSessionName, SessionStore } from "./sessions.js";
import { openMessageSession } from "./session-open.js";
import { clearDevice, getHost, listHosts, loadDeviceKey, saveDeviceKey, saveHost } from "./store.js";
import type { HostRecord } from "./store.js";
import { consumePairFragment } from "./ui.js";
import type { PairSubmit } from "./ui.js";
import "./styles.css";
import "./shelf.css";
import "./keybar-clusters.css";
import "./session-desktop.css";
import "./home-desktop.css";
import "./webmcp.js";

async function ensureDeviceKey(): Promise<DeviceKey> {
  const existing = await loadDeviceKey();
  if (existing) {
    return existing;
  }
  const fresh = await generateDeviceKey();
  await saveDeviceKey(fresh);
  return fresh;
}

async function main(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app element");
  }
  // A mistyped URL goes home first, in this document: the editor and
  // guest checks below then read "/" and never match, and the app boots
  // on its own route — no reload, no round-trip, query and hash kept.
  redirectUnknownRoute(globalThis.location, globalThis.history);
  // Back from a guest's GitHub sign-in (the callback lands on /): resume
  // the guest link this tab left from, so the check below mounts it.
  resumeGuestReturn(globalThis.location, globalThis.history);
  // The graph editor rides its own lazy chunk: no relay, no pairing, no
  // login — the drafts API it posts to is public and CORS-open.
  if (globalThis.location?.pathname.startsWith("/editor") === true) {
    const { mountEditor } = await import("./editor/editor.js");
    mountEditor(root);
    return;
  }
  // A guest link rides its own chunk: no pairing, no host picker —
  // the link names the room and the host. The honeycomb lives in the
  // header band each view paints, never behind the page.
  if (globalThis.location?.pathname.startsWith("/g/") === true) {
    const { mountGuest } = await import("./guest.js");
    await mountGuest(root);
    return;
  }
  let prefill = consumePairFragment();
  // An unsigned `/pair#CODE` deep link signs in first: keep the code this
  // tab-only slot so the return trip still fills the form. Blank fragments
  // store nothing.
  if (prefill !== null && prefill.trim() !== "") {
    rememberOwnerPairReturn(prefill);
  }
  const hintBefore = sessionHinted();
  const identity = await fetchIdentity();
  const login = identity?.login ?? null;
  // The user whose stored shelf files apply: from the identity, or from
  // the last one this browser showed when the boot happens offline.
  let ownerUid: number | null = identity?.uid ?? null;

  // A notification tap lands on /?graph=<id>: keep the id until the
  // first host connection, then open it there and forget it — a refresh
  // must not reopen it, and a later host switch is the user's own move.
  // A file_received tap lands on /?file=<id>&session=<id> the same way.
  let pendingGraph: string | null = null;
  let pendingFile: { file: string; session: string | null } | null = null;
  // An agent message tap lands on /?session=<id>: open that session.
  let pendingSession: string | null = null;
  try {
    const params = new URLSearchParams(globalThis.location?.search ?? "");
    const graph = params.get("graph");
    const file = params.get("file");
    if (file !== null && file !== "") {
      pendingFile = { file, session: params.get("session") || null };
      params.delete("file");
      params.delete("session");
    } else if (params.get("session")) {
      pendingSession = params.get("session");
      params.delete("session");
    }
    if (graph !== null && graph !== "") {
      pendingGraph = graph;
      params.delete("graph");
    }
    if (pendingGraph !== null || pendingFile !== null || pendingSession !== null) {
      const query = params.toString();
      globalThis.history?.replaceState(null, "", `${globalThis.location.pathname}${query === "" ? "" : `?${query}`}`);
    }
  } catch {
    pendingGraph = null;
  }
  const relay = new RelaySocket(defaultRelayUrl());
  const keepalive = new RelayKeepalive({ relay });
  const store = new SessionStore();
  const catalog = new CatalogStore();
  let onlineHosts: OnlineHost[] = [];
  let manager: ConnectionManager | null = null;
  const updater = createUpdateWatcher({
    isConnected: () => manager?.connected === true,
    hasUnsentText: () => hasUnsentDraft(),
    onNotice: (show) => showUpdateNotice(root, show),
  });
  updater.start();
  onComposerChange(() => {
    updater.tryApply();
  });
  // The shelf speaks only while the host's hello carries "shelf".
  // The push control speaks only while the host's hello carries "push";
  // its state changes repaint the sessions home in place, never leaving
  // a terminal or graph the user is looking at.
  let shellRef: Shell | null = null;
  const push = new PushController({
    send: (data) => manager?.send(data) ?? false,
    onChange: () => {
      shellRef?.repaintSessionsHome();
    },
  });
  const shelf = new ShelfController({
    send: (data) => manager?.send(data) ?? false,
    sessions: store,
  });
  // The watched graphs: the list the Graphs tab keeps current and the one
  // open graph's state, through the same connection.
  const graphsSync: GraphsSync = new GraphsSync({
    send: () => graphs.requestList(),
    onScreen: () => shell.isGraphsOnScreen(),
    onChange: () => patchSyncDot(root, graphsSync.view()),
  });
  const graphs = new GraphStore({
    send: (data) => manager?.send(data) ?? false,
    onListReply: () => graphsSync.reply(),
    onReset: () => graphsSync.reset(),
    cache: graphCache,
  });
  // The host's system metrics behind the strip and the SysInfo view.
  const metrics = new MetricsStore({ send: (data) => manager?.send(data) ?? false });

  // The owner's notification centre: the bell, the sheet and the frames.
  // A tap opens the graph; a file_received tap opens its session for now.
  // The Files viewer opens once the session's Files page mounts (FileOpen).
  const fileOpen = new FileOpen({
    hasFile: (fileId) => shelf.hasFile(fileId),
    sessionKnown: (sessionId) => !store.loaded() || store.get(sessionId) !== null,
    openPageFile: (fileId) => shelf.openPageFile(fileId),
    subscribe: (listener) => shelf.subscribe(listener),
    showFilesPane: () => shellRef?.showFilesPane(),
  });
  // A null session is the home's Files; otherwise the session's Files.
  const showSession = (id: string | null): void => {
    if (id === null) {
      shellRef?.showHomeFiles();
    } else {
      shellRef?.showSession(id, id);
    }
  };
  // A message's session opens; one the host no longer lists opens the
  // sessions home with the "That session is gone." note.
  const openSessionOrGone = (id: string): boolean =>
    openMessageSession(id, {
      isKnown: (sessionId) => store.isKnown(sessionId),
      showSession: (sessionId) => shellRef?.showSession(sessionId, sessionId),
      showSessions: () => shellRef?.showSessions(),
    });
  // A ?session= tap waits for the host's session list, then opens once.
  store.subscribe(() => {
    if (pendingSession !== null && store.loaded()) {
      const id = pendingSession;
      pendingSession = null;
      openSessionOrGone(id);
    }
  });
  // A row opens what it is about; false when the graph or file is gone.
  const notifications: NotificationCentre = new NotificationCentre({
    send: (data) => manager?.send(data) ?? false,
    reqId: () => newReqId(),
    openItem: (item) =>
      openNotificationItem(item, {
        graphKnown: (graphId) => !graphs.hasListed() || graphs.list().some((graph) => graph.id === graphId),
        openGraph: (graphId) => shellRef?.openGraph(graphId, graphId),
        openFile: (sessionId, fileId) => fileOpen.open(sessionId, fileId, showSession),
        openSession: (sessionId) => openSessionOrGone(sessionId),
      }),
  });

  const shell: Shell = createShell(
    root,
    store,
    {
      onPair: (submit) => void doPair(submit),
      onConnect: (hostId) => void doConnect(hostId),
      onDisconnect: () => void doDisconnect(),
      onRetry: () => manager?.retryNow(),
      onPairAgain: () => {
        catalog.clear();
        // Unwatch while the channel is still open so the host sees it.
        metrics.unwatch();
        manager?.stop();
        manager = null;
        graphs.reset();
        metrics.reset();
        shell.showPair();
      },
      onOpenSession: (id, spawnName) => {
        shell.showSession(id, openSessionName(id, store, spawnName));
      },
      onLeaveSession: () => {
        // Leave the view before closing the controller so teardown's
        // fitted resize goes out while the session is still attached.
        shell.showSessions();
        controller.close();
      },
      // The route owns the attach lifecycle: it mounts on a visible
      // page and drops on unmount or hide, and the host answers every
      // attach with a fresh snapshot that repaints the terminal.
      onAttachSession: (id) => {
        controller.open(id);
      },
      onDetachSession: () => {
        controller.close();
      },
      onSignOut: () => void doSignOut(false),
      onForgetDevice: () => void doSignOut(true),
      onKeyPress: (bytes) => {
        controller.sendInputBytes(bytes);
      },
      onTerminalInput: (bytes) => {
        controller.sendInputBytes(bytes);
      },
      onControlSize: (cols, rows) => {
        controller.sendResize(cols, rows);
      },
      onReleaseSize: () => {
        controller.releaseSize();
      },
      onKill: (req) => controller.kill(req),
      onSpawn: (spawn, req) => manager?.send(buildSpawn(req, spawn)) ?? false,
      onResumableList: (req) => manager?.send(buildResumableList(req)) ?? false,
      onResume: (id, req) => manager?.send(buildSessionResume(req, id)) ?? false,
      onDirList: (path, req) => manager?.send(buildDirList(req, path)) ?? false,
      onCompose: (draft, req) => manager?.send(buildCompose(req, draft)) ?? false,
      onSendDraft: (draft, req) => controller.sendPromptDraft(draft, req),
      onSendTyped: (text) => controller.sendInputText(text),
      onTranscribe: (req, mime, dataB64) => controller.sendTranscribe(req, mime, dataB64),
      onTranscribeCancel: (req) => controller.sendTranscribeCancel(req),
      onSchedule: (draft, fireAt, req) => controller.sendPromptSchedule(draft, fireAt, req),
      onScheduledList: (req) => controller.sendScheduledList(req),
      onScheduledCancel: (scheduleId, req) => controller.sendScheduledCancel(scheduleId, req),
      onQuickList: (req) => controller.sendQuickPromptsList(req),
      onQuickPrompt: (name, req) => controller.sendQuickPrompt(name, req),
      onGraphsRequest: () => {
        graphsSync.refresh();
      },
      onWatchGraph: (id) => {
        graphs.watch(id);
      },
      onUnwatchGraph: () => {
        graphs.unwatch();
      },
      onGraphControl: (req, id, action) => {
        return manager?.send(buildGraphControl(req, id, action)) ?? false;
      },
      onWatchMetrics: () => {
        metrics.watch();
      },
      onUnwatchMetrics: () => {
        metrics.unwatch();
      },
      onTunnelSend: (data) => manager?.send(data) ?? false,
    },
    { catalog, shelf, graphs, graphsSync, metrics, push, notifications },
  );
  shellRef = shell;

  const controller = new SessionController({
    send: (data) => manager?.send(data) ?? false,
    terminal: () => ({
      write: (data) => shell.writeTerminal(data),
      clear: () => shell.clearTerminal(),
    }),
    onExited: (_id, code) => shell.showSessionExited(code),
  });

  const refreshPaired = async () => {
    shell.setPairedHosts(await listHosts());
  };

  const router = createFrameRouter({ store, controller, shell, catalog, shelf, graphs, metrics, push, tunnel: shell.tunnelFrames ?? undefined, notifications });

  function startSession(host: HostRecord): void {
    // Detach while the old connection is still open so the host sees it.
    controller.close();
    metrics.unwatch();
    manager?.stop();
    catalog.clear();
    shelf.reset();
    graphs.reset();
    metrics.reset();
    shell.setHostLabel(host.label);
    shell.setHostId(host.host_id);
    shell.showSessions();
    shelf.setScope(ownerUid === null ? null : { uid: ownerUid, host: host.host_id });
    graphs.setScope(ownerUid === null ? null : { uid: ownerUid, host: host.host_id });
    const frames = createChannelHandler({
      onSnapshot: router.handleSnapshot,
      onFrame: router.handleFrame,
    });
    const next = new ConnectionManager({ relay, host, device });
    manager = next;
    next.onState((state) => {
      shell.setConnectionState(state);
      graphsSync.setLinked(state === "connected");
      if (state !== "connected") {
        // A viewer delete still waiting for its answer fails at once.
        shelf.connectionDropped();
        push.handleClosed();
        if (state.startsWith("retrying") || state.startsWith("failed:")) {
          void updater.check();
        } else {
          updater.tryApply();
        }
      }
      if (state === "connected") {
        // A fresh connect and a reconnect both land here: refresh the
        // catalog and the list, and the open session re-attaches for a
        // fresh snapshot. An open graph watch re-sends too — the host
        // lost the subscription with the old connection.
        next.send(buildCatalog(newReqId()));
        next.send(buildList(newReqId()));
        controller.reattach();
        graphs.rewatch();
        metrics.rewatch();
        // A notification tap's deep link: the graph opens on the first
        // connection, once sign-in and the host connection are behind us.
        if (pendingGraph !== null) {
          const graph = pendingGraph;
          pendingGraph = null;
          shell.openGraph(graph, graph);
        }
        // A file_received tap: the row is read and the file opens in its session.
        if (pendingFile !== null) {
          const tap = pendingFile;
          pendingFile = null;
          notifications.markFileRead(tap.file);
          fileOpen.arm(tap.session, tap.file, showSession);
        }
      }
    });
    next.onMessage((data) => frames.push(data));
    next.start();
  }

  const device = await ensureDeviceKey();

  async function doPair(submit: PairSubmit): Promise<void> {
    shell.setPairBusy(true);
    shell.setPairError(null);
    try {
      await relay.connect();
    } catch {
      shell.setPairBusy(false);
      // The door answers 401 where the socket only sees an error: a dead
      // session lands on the sign-in notice, anything else is the relay.
      if (await sessionDied()) {
        await handleSessionExpired();
        return;
      }
      shell.setPairError("Could not reach the relay");
      return;
    }
    const picked = onlineHosts.find((host) => host.host_id === submit.hostId);
    const stored = await getHost(submit.hostId);
    const hostLabel = picked?.label ?? stored?.label ?? submit.hostId;
    try {
      const host = await runPairing({
        relay,
        hostId: submit.hostId,
        hostLabel,
        code: submit.code,
        deviceLabel: submit.label,
        device,
        saveHost,
      });
      await refreshPaired();
      startSession(host);
    } catch (err) {
      shell.setPairError(err instanceof Error ? err.message : "Pairing failed");
    } finally {
      shell.setPairBusy(false);
    }
  }

  async function doConnect(hostId: string): Promise<void> {
    const host = await getHost(hostId);
    if (!host) {
      await refreshPaired();
      shell.showHosts();
      return;
    }
    startSession(host);
  }

  // Alive from the login check below until a sign-out ends it; a late
  // relay close after that must not sign out twice.
  let sessionAlive = true;

  // The sign-out path for an expired session: like a manual sign-out but
  // without the /auth/logout round trip (the cookie is already dead), and
  // with the one-time notice armed for the sign-in paint.
  async function handleSessionExpired(): Promise<void> {
    if (!sessionAlive) {
      return;
    }
    sessionAlive = false;
    armSessionExpiredNotice();
    clearSessionHint();
    // Leave the view before closing the controller so an owned session
    // sends its fitted resize while the session and connection are open.
    shell.setLogin(null);
    shell.showSignIn();
    controller.close();
    metrics.unwatch();
    manager?.stop();
    manager = null;
    updater.tryApply();
    catalog.clear();
    shelf.reset();
    graphs.reset();
    metrics.reset();
    onlineHosts = [];
    keepalive.stop();
    relay.close();
  }

  // A 401 on /auth/me clears the hints; a hint armed before and gone after
  // means the session died (a live session or a dead relay keeps them).
  async function sessionDied(): Promise<boolean> {
    if (!sessionHinted()) {
      return false;
    }
    await fetchLogin();
    return !sessionHinted();
  }

  async function doSignOut(forget: boolean): Promise<void> {
    sessionAlive = false;
    shell.setSignOutError(null);
    try {
      await signOut();
    } catch (err) {
      shell.setSignOutError(err instanceof Error ? err.message : "Could not sign out");
      return;
    }
    // Leave the view before closing the controller so an owned session
    // sends its fitted resize while the session and connection are open.
    // The stored graphs go with the stored files, before the sign-in
    // screen is reached: the user's copies on every host.
    if (ownerUid !== null) {
      await graphCache.clearUser(ownerUid);
    }
    shell.setLogin(null);
    shell.showSignIn();
    // The server session is gone: drop everything that only made sense
    // signed in — the peer, the relay socket, the caches — and, on
    // Forget, the pairing keys themselves. The keys stay otherwise.
    // The user's stored copies go before the connection closes.
    await shelf.purgeStoredFiles();
    ownerUid = null;
    controller.close();
    metrics.unwatch();
    manager?.stop();
    manager = null;
    updater.tryApply();
    catalog.clear();
    shelf.reset();
    graphs.setScope(null);
    graphs.reset();
    metrics.reset();
    keepalive.stop();
    relay.close();
    if (forget) {
      try {
        await clearDevice();
      } catch {
        // The session is already dead; a stale key row is repaired on
        // the next pair, never a reason to hold the sign-in screen.
      }
    }
  }

  async function doDisconnect(): Promise<void> {
    sessionAlive = false;
    // Detach while the connection is still open so the host sees it.
    controller.close();
    metrics.unwatch();
    manager?.stop();
    manager = null;
    updater.tryApply();
    catalog.clear();
    shelf.reset();
    graphs.reset();
    metrics.reset();
    const stored = await listHosts();
    await refreshPaired();
    if (stored.length === 0) {
      shell.showPair();
    } else {
      shell.showHosts();
    }
  }

  relay.onFrame((frame) => {
    if (frame.from !== "relay") {
      return;
    }
    const hosts = parseHostsList(frame.body);
    if (hosts) {
      onlineHosts = hosts;
      shell.setOnlineHosts(hosts);
      return;
    }
  });

  relay.onClose((ev) => {
    if (!sessionAlive) {
      return;
    }
    // The relay's 4401 names a dead session: sign out instead of retrying.
    // A failed upgrade answers 401 where the socket only sees the close,
    // so ask /auth/me whether the session died; anything else is the relay
    // and keeps the disconnected state with its retries.
    if (ev.code === SESSION_EXPIRED_CLOSE_CODE) {
      void handleSessionExpired();
      return;
    }
    void sessionDied().then((died) => {
      if (died) {
        void handleSessionExpired();
      }
    });
  });

  if (login === null) {
    // While offline with an active session hint and paired host, show the
    // cached offline home instead of kicking the user to sign-in.
    if (globalThis.navigator?.onLine === false && sessionHinted()) {
      const offlineHosts = await listHosts();
      const offlineHost = offlineHosts[0];
      if (offlineHost) {
        shell.setHostLabel(offlineHost.label);
        shell.setHostId(offlineHost.host_id);
        shell.setConnectionState("offline");
        shell.showSessions();
        ownerUid = await shelf.lastOwnerUid();
        shelf.setScope(ownerUid === null ? null : { uid: ownerUid, host: offlineHost.host_id });
        graphs.setScope(ownerUid === null ? null : { uid: ownerUid, host: offlineHost.host_id });
        globalThis.window?.addEventListener(
          "online",
          () => {
            void fetchIdentity().then((nextIdentity) => {
              if (nextIdentity === null) {
                shell.showSignIn();
                return;
              }
              ownerUid = nextIdentity.uid;
              shell.setLogin(nextIdentity.login);
              keepalive.start();
              startSession(offlineHost);
              void relay.connect().catch(() => {});
            });
          },
          { once: true },
        );
        return;
      }
    }
    // A 401 on /auth/me clears the hints: a hint armed before and gone
    // after means the session died on the way in, so the sign-in paint
    // carries the notice. A first visit never fetches and stays quiet.
    if (hintBefore && !sessionHinted()) {
      armSessionExpiredNotice();
    }
    shell.showSignIn();
    return;
  }
  shell.setLogin(login);
  keepalive.start();
  await refreshPaired();
  const stored = await listHosts();
  // Back from sign-in with a kept code: it arrives as the form's prefill
  // and is forgotten at once, so a refresh shows an empty form. A code
  // carried in on the fragment is used directly below: forget the
  // tab-only copy kept above, or the next refresh would prefill again.
  if (prefill !== null) {
    resumeOwnerPairReturn();
  } else {
    prefill = resumeOwnerPairReturn() ?? null;
  }
  if (prefill !== null || stored.length === 0) {
    shell.showPair(prefill ?? undefined);
  } else if (stored.length === 1 && stored[0]) {
    startSession(stored[0]);
  } else {
    shell.showHosts();
  }

  try {
    await relay.connect();
  } catch {
    void updater.check();
    shell.setPairError("Could not reach the relay");
    if (!manager) {
      shell.setConnectionState("failed: Could not reach the relay");
    }
  }
}

main().catch((err: unknown) => {
  const root = document.getElementById("app");
  if (root) {
    root.textContent = err instanceof Error ? err.message : "Could not start the app";
  }
});
