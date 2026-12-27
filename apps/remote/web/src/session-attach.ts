// SPDX-License-Identifier: Apache-2.0
// The session side of the Files viewer's "Attach to session" button and of
// a Files chip. Both queue the file on AttachPending, show the session, and
// let the terminal's attach write the text once. The button is offered only
// while a session is open, the viewer is not a guest's, and the session is
// still running.

import type { AttachPending } from "./attach-pending.js";
import type { ShelfItem } from "./protocol.js";
import type { ShelfAttach } from "./shelf-viewer-attach.js";

export interface SessionAttachDeps {
  route: { readonly openId: string | null };
  attachments: AttachPending;
  /** Show the session pane the attachment lands in. */
  showSession: () => void;
}

/**
 * Attach one file to the open session: queue it, show the session, and
 * write now if the terminal is already attached (the attach writes it
 * otherwise). Nothing happens while no session is open.
 */
export function attachToSession(deps: SessionAttachDeps, id: string, path: string): void {
  const openId = deps.route.openId;
  if (openId === null) {
    return;
  }
  deps.attachments.queue(openId, id, path);
  deps.showSession();
  deps.attachments.flush(openId);
}

/** The attach rule and the attach itself, for the Files page's viewer. */
export function sessionAttach(deps: SessionAttachDeps): ShelfAttach {
  return {
    canAttach: () => {
      const id = deps.route.openId;
      return id !== null && deps.attachments.offers(id);
    },
    onAttach: (item: ShelfItem) => {
      attachToSession(deps, item.file_id, item.path ?? item.name);
    },
  };
}
