// SPDX-License-Identifier: Apache-2.0
// The shell's public contracts: callbacks the shell fires, the handle it
// returns, and the optional stores it embeds. Split out of app.js once the
// shell hit the size gate; app.js re-exports these so existing imports from
// "./app.js" keep working.

import type { NotificationCentre } from "./notification-centre.js";
import type { CatalogStore } from "./catalog.js";
import type { QuickPrompt } from "./protocol-quick.js";
import type { DirList } from "./dir-protocol.js";
import type { GraphStore } from "./graph-store.js";
import type { SyncView } from "./graphs-sync.js";
import type { MetricsStore } from "./metrics-store.js";
import type {
  GraphControlAction,
  PromptDraft,
  ResumableSession,
  ScheduledItem,
  SpawnRequest,
} from "./protocol.js";
import type { PushController } from "./push.js";
import type { OnlineHost } from "./relay.js";
import type { ShelfHandle } from "./shelf-controller.js";
import type { TerminalFactory } from "./terminal.js";
import type { PairSubmit } from "./ui.js";

export interface ShellCallbacks {
  onPair: (submit: PairSubmit) => void;
  onConnect: (hostId: string) => void;
  onDisconnect: () => void;
  onRetry: () => void;
  onPairAgain: () => void;
  onOpenSession: (id: string, spawnName?: string) => void;
  onLeaveSession: () => void;
  /** The session route mounted on a visible page: attach the session. */
  onAttachSession?: (id: string) => void;
  /** The session route unmounted or the page hid: detach the session. */
  onDetachSession?: (id: string) => void;
  /** Sign out through POST /auth/logout, from the header account menu. */
  onSignOut: () => void;
  /** Forget this device (pairing keys go too) after the shell's confirm. */
  onForgetDevice: () => void;
  /** Key-bar bytes with the latches applied; the session route owns them. */
  onKeyPress: (bytes: Uint8Array) => void;
  /** Phone-keyboard bytes with the latches applied. */
  onTerminalInput: (bytes: Uint8Array) => void;
  /**
   * The device asserts its PTY size for the open session (send
   * resize{id,cols,rows}): the cols × rows that fit this device's panel.
   * Fires on every terminal mount and (debounced) whenever the panel
   * changes.
   */
  onControlSize: (cols: number, rows: number) => void;
  /** Leaving the session: release the asserted size back to the host. */
  onReleaseSize: () => void;
  /**
   * The session view's Close sent its second tap: kill{req,id} for the
   * open session. False when nothing went out (no session, no channel).
   */
  onKill: (req: string) => boolean;
  /** False when the frame could not be sent; the dialog then says so. */
  onSpawn: (spawn: SpawnRequest, req: string) => boolean;
  /** The New dialog's Resume pane asks for the host's history. */
  onResumableList?: (req: string) => boolean;
  /** Resume one recorded conversation the pane listed. */
  onResume?: (id: string, req: string) => boolean;
  /** The directory picker's dir_list request; false when it cannot send. */
  onDirList?: (path: string | undefined, req: string) => boolean;
  onCompose: (draft: PromptDraft, req: string) => boolean;
  onSendDraft: (draft: PromptDraft, req: string) => boolean;
  /** One line exactly as typed, through the input frame (no req lands). */
  onSendTyped: (text: string, req: string) => boolean;
  /** Browser dictation audio for the host's BYO STT; false when unsent. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
  /** Drop an in-flight dictation on the host; false when nothing went out. */
  onTranscribeCancel?: (req: string) => boolean;
  onSchedule: (draft: PromptDraft, fireAt: string, req: string) => boolean;
  onScheduledList: (req: string) => boolean;
  onScheduledCancel: (scheduleId: string, req: string) => boolean;
  /** Ask the host for its quick prompts; false when nothing went out. */
  onQuickList?: (req: string) => boolean;
  /** Send one quick prompt by name to the open session. */
  onQuickPrompt?: (name: string, req: string) => boolean;
  /** Ask the host for the graphs list (the Graphs tab shows and polls it). */
  onGraphsRequest: () => void;
  /** Start watching a graph: the host pushes graph_state until unwatched. */
  onWatchGraph: (id: string) => void;
  /** Stop watching: back, switching tab or hiding the page. */
  onUnwatchGraph: () => void;
  /**
   * The graph view's Pause/Continue: graph_control{req,id,action}.
   * False when nothing went out (no connection yet).
   */
  onGraphControl: (req: string, id: string, action: GraphControlAction) => boolean;
  /** Watch the host's metrics while the strip or the SysInfo view shows. */
  onWatchMetrics?: () => void;
  /** Stop watching: hiding the page, entering the terminal, leaving. */
  onUnwatchMetrics?: () => void;
  /** Send one phone-tunnel frame; false when nothing went out. */
  onTunnelSend?: (data: string) => boolean;
}

export interface Shell {
  /** Whether the Graphs list is on the screen (home tab or session pane). */
  isGraphsOnScreen: () => boolean;
  showSignIn: () => void;
  showPair: (prefillCode?: string) => void;
  showHosts: () => void;
  showSessions: () => void;
  showSession: (id: string, name: string) => void;
  /** A notification tap's deep link: open the graph after auth/connection. */
  openGraph: (id: string, name?: string) => void;
  /** The session view's Files pane comes up (a file_received tap). */
  showFilesPane: () => void;
  /** The home's Files tab comes up (a file_received tap with no session). */
  showHomeFiles: () => void;
  /** Repaint the sessions home when already there; anywhere else, nothing. */
  repaintSessionsHome: () => void;
  showNew: () => void;
  showBuilder: () => void;
  setLogin: (login: string | null) => void;
  setHostLabel: (label: string) => void;
  setHostId: (id: string) => void;
  setConnectionState: (state: string) => void;
  setOnlineHosts: (hosts: OnlineHost[]) => void;
  setPairedHosts: (hosts: { host_id: string; label: string }[]) => void;
  setPairError: (message: string | null) => void;
  setPairBusy: (busy: boolean) => void;
  setSignOutError: (message: string | null) => void;
  ensureTerminal: (id: string, cols: number, rows: number) => void;
  /** The host's `resized` frame for the open session. */
  sessionResized: (id: string, cols: number, rows: number) => void;
  writeTerminal: (data: Uint8Array) => void;
  clearTerminal: () => void;
  showSessionExited: (code: number) => void;
  /** The open session was removed on the host, whoever caused it. */
  sessionRemoved: (id: string) => void;
  /** A kill{req} error matched the pending close; true when consumed. */
  killError: (req: string | null, message: string) => boolean;
  /** The host greets: the graph view's pause/continue gate follows hello. */
  graphHello: (features: string[]) => void;
  /** The host greets: the Web tab follows the tunnel feature. */
  webHello: (features: string[]) => void;
  /** The host greets: the New dialog offers Resume only when it does. */
  resumeHello: (features: string[]) => void;
  /** The host's recorded conversations answer the Resume pane's request. */
  resumeList: (sessions: ResumableSession[]) => void;
  /** The host greets: the New dialog's folder picker follows dir_list. */
  dirHello: (features: string[]) => void;
  /** The host greets: the push row follows the push feature. */
  pushHello: (features: string[]) => void;
  /** A dir_list reply for the open folder picker. */
  dirList: (list: DirList) => void;
  /** A graph_control ok; true when the graph route consumed it. */
  graphControlOk: (req: string) => boolean;
  /** A graph_control error; true when the graph route consumed it. */
  graphControlError: (req: string | null, message: string) => boolean;
  sheetSpawned: (req: string, id: string) => void;
  sheetComposed: (req: string, text: string) => void;
  /** A `transcribed` reply to a dictation request, routed by pending req. */
  sheetTranscribed: (req: string, text: string) => void;
  sheetScheduled: (req: string, item: ScheduledItem) => void;
  sheetScheduledList: (req: string, items: ScheduledItem[]) => void;
  sheetQuickPrompts: (req: string, items: QuickPrompt[]) => void;
  sheetOk: (req: string) => void;
  sheetError: (message: string, req: string | null, code: string) => void;
  /**
   * The tunnel screen's frame sink (owner only; null on the guest view).
   * The frame router feeds it tunnel_list and the fetch answers.
   */
  tunnelFrames: { handleFrame: (frame: unknown) => boolean } | null;
  dispose: () => void;
}

export interface ShellDeps {
  terminalFactory?: TerminalFactory;
  catalog?: CatalogStore;
  /** The session shelf; without it (or without the feature) no UI. */
  shelf?: ShelfHandle;
  /** The watched graphs; without it the Graphs tab stays empty. */
  graphs?: GraphStore;
  /** The Graphs list's sync: the dot's state; without it the dot stays idle. */
  graphsSync?: { view: () => SyncView };
  /** The host metrics; without it no strip and no SysInfo view. */
  metrics?: MetricsStore | null;
  /** The push control; without it (or the feature) no notification row. */
  push?: PushController | null;
  /** The owner's notification centre; without it no bell. */
  notifications?: NotificationCentre | null;
}
