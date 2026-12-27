// SPDX-License-Identifier: Apache-2.0
// Wires the one attachment path (AttachPending) into the shell: its target
// is the open session route and the store, its writer types the text and
// marks the file taken, and the Files page gets the viewer's Attach button
// and its upload tray. The route's own rules live in attach-pending.ts.

import { AttachPending } from "./attach-pending.js";
import type { AttachTarget } from "./attach-pending.js";
import type { ShelfHandle } from "./shelf-controller.js";
import type { SessionStore } from "./sessions.js";
import { attachToSession, sessionAttach } from "./session-attach.js";
import type { SessionRoute } from "./session-route.js";
import { mountUploads } from "./upload-view.js";
import type { UploadView } from "./upload-view.js";

export interface AttachWiringDeps {
  route: () => Pick<SessionRoute, "openId" | "isGuest" | "isAttached">;
  store: Pick<SessionStore, "get">;
  shelf: ShelfHandle | null;
  typeText: (text: string) => void;
  /** Repaint the Files tray after a write: it may be hidden behind the session. */
  repaintFiles: () => void;
}

/** The shell's one AttachPending: every path that attaches a file goes here. */
export function createAttachments(deps: AttachWiringDeps): AttachPending {
  return new AttachPending({
    target: (): AttachTarget => {
      const route = deps.route();
      return {
        openId: route.openId,
        isGuest: route.isGuest,
        attached: route.isAttached,
        status: (id) => deps.store.get(id)?.status ?? null,
      };
    },
    write: (text, id) => {
      deps.typeText(text);
      deps.shelf?.takeAttachment(id);
      deps.repaintFiles();
    },
  });
}

export interface FilesPageDeps {
  host: HTMLElement;
  route: Pick<SessionRoute, "openId">;
  shelf: ShelfHandle;
  attachments: AttachPending;
  showSession: () => void;
  typeText: (text: string) => void;
}

/** The Files page: the viewer's Attach button plus the page's upload tray. */
export function mountFilesPage(deps: FilesPageDeps): UploadView {
  const { route, attachments, showSession } = deps;
  const attach = sessionAttach({ route, attachments, showSession });
  deps.shelf.mountPage(deps.host, () => route.openId, attach);
  return mountUploads({
    root: deps.host,
    shelf: deps.shelf,
    sessionId: () => route.openId,
    origin: "files",
    attachments,
    attachFile: (id, path) => attachToSession({ route, attachments, showSession }, id, path),
    typeText: deps.typeText,
  });
}
