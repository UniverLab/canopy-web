// SPDX-License-Identifier: Apache-2.0
import type { NotificationItem } from "./notification-protocol.js";

// Opening a file_received notification: its session shows, the session's
// Files pane comes up, and the viewer opens on that file once the Files page
// has mounted (the shelf announces every mount, so `landed` runs then).

export interface FileOpenDeps {
  /** True when a file of a known shelf has this id. */
  hasFile: (fileId: string) => boolean;
  /** True when the session is still on the host's list (or the list is not read yet). */
  sessionKnown: (sessionId: string) => boolean;
  /** Opens the viewer on a file of the mounted Files page; false when none shows it. */
  openPageFile: (fileId: string) => boolean;
  /** Listens to shelf changes; a Files page mount is one of them. */
  subscribe: (listener: () => void) => () => void;
  /** Shows the Files pane of the session view. */
  showFilesPane: () => void;
}

/** What a notification row opens: a graph, a file, or nothing when its target is gone. */
export interface NotificationTargets {
  /** True when the graph is still on the host's list (or the list is not read yet). */
  graphKnown: (graphId: string) => boolean;
  openGraph: (graphId: string) => void;
  /** Opens a file in its session, or in the home's Files when the session is null. */
  openFile: (sessionId: string | null, fileId: string) => boolean;
  /**
   * Opens a message's session; a session no longer listed opens the sessions
   * home with the "That session is gone." note instead. Always true once called.
   */
  openSession: (sessionId: string) => boolean;
}

/** Opens what a row is about; false when the graph or file is gone, and nothing opens then. */
export function openNotificationItem(
  item: Pick<NotificationItem, "kind" | "graph_id" | "session_id" | "file_id">,
  targets: NotificationTargets,
): boolean {
  if (item.kind === "file_received") {
    return item.file_id !== null && targets.openFile(item.session_id, item.file_id);
  }
  if (item.kind === "agent_message") {
    return item.session_id !== null && targets.openSession(item.session_id);
  }
  if (item.graph_id === null || !targets.graphKnown(item.graph_id)) {
    return false;
  }
  targets.openGraph(item.graph_id);
  return true;
}

export class FileOpen {
  private pending: string | null = null;
  private readonly deps: FileOpenDeps;

  constructor(deps: FileOpenDeps) {
    this.deps = deps;
    deps.subscribe(() => this.landed());
  }

  /** A sheet tap: opens only when the file is known; `show` brings its session (or the home Files) up. */
  open(sessionId: string | null, fileId: string, show: (id: string | null) => void): boolean {
    if (!this.deps.hasFile(fileId)) {
      return false;
    }
    return this.arm(sessionId, fileId, show);
  }

  /** Arms the viewer on the file, then shows its session, or the home Files when there is none. A gone session opens nothing. */
  arm(sessionId: string | null, fileId: string, show: (id: string | null) => void): boolean {
    if (sessionId !== null && !this.deps.sessionKnown(sessionId)) {
      return false;
    }
    this.pending = fileId;
    show(sessionId);
    return true;
  }

  /** The Files page shows the file: the pane comes up and the viewer opens. */
  private landed(): void {
    if (this.pending !== null && this.deps.openPageFile(this.pending)) {
      this.pending = null;
      this.deps.showFilesPane();
    }
  }
}
