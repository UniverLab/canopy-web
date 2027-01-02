// SPDX-License-Identifier: Apache-2.0
// The session side of the Files viewer's "Attach to session" button and of
// a Files chip. Both queue the file on AttachPending, show the session, and
// let the terminal's attach write the text once. The button is offered only
// while a session is open, the viewer is not a guest's, and the session is
// still running.

import type { AttachPending } from "./attach-pending.js";
import type { SessionItem, ShelfItem } from "./protocol.js";
import type { SessionStore } from "./sessions.js";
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
export function attachToSession(
  deps: SessionAttachDeps,
  id: string,
  path: string,
  mime: string | null = null,
): void {
  const openId = deps.route.openId;
  if (openId === null) {
    return;
  }
  attachToSessionId(deps, openId, id, path, mime);
}

/**
 * Queue one file for an explicit session: the home picker's path, where no
 * session is open yet. The route's attach flushes it once the terminal is
 * attached; until then it waits in the queue like any other attachment.
 */
export function attachToSessionId(
  deps: SessionAttachDeps,
  sessionId: string,
  id: string,
  path: string,
  mime: string | null = null,
): void {
  deps.attachments.queue(sessionId, id, path, mime);
  deps.showSession();
  deps.attachments.flush(sessionId);
}

/**
 * Every session that admits a file right now. The open one counts through
 * the same offers() the viewer rule reads; with no session open offers()
 * stays false everywhere, so any other session still around to take the
 * file counts through the same status rule canOffer gates on — queued
 * until its terminal attaches and flushes.
 */
export function listSendableSessions(
  store: Pick<SessionStore, "list">,
  attachments: AttachPending,
): SessionItem[] {
  const out: SessionItem[] = [];
  for (const session of store.list()) {
    if (attachments.offers(session.id) || session.status !== "exited") {
      out.push(session);
    }
  }
  return out;
}

/** The attach rule and the attach itself, for the Files page's viewer. */
export function sessionAttach(deps: SessionAttachDeps): ShelfAttach {
  return {
    canAttach: () => {
      const id = deps.route.openId;
      return id !== null && deps.attachments.offers(id);
    },
    onAttach: (item: ShelfItem) => {
      attachToSession(
        deps,
        item.file_id,
        item.path ?? item.name,
        item.path !== undefined ? item.mime : null,
      );
    },
  };
}
