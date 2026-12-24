// SPDX-License-Identifier: Apache-2.0
// The session side of the Files viewer's "Attach to session" button. It
// types the same reference the paperclip's chip types, submits nothing,
// and shows the session. The button is offered only while a session is
// open, the viewer is not a guest's, and the session is still running.

import type { ShelfItem } from "./protocol.js";
import type { SessionStore } from "./sessions.js";
import { attachmentText } from "./upload.js";
import type { ShelfAttach } from "./shelf-viewer-attach.js";

export interface SessionAttachDeps {
  route: { readonly openId: string | null; readonly isGuest: boolean };
  store: SessionStore;
  /** Type text into the open session's terminal, without a newline. */
  typeText: (text: string) => void;
  /** Show the session pane the attachment landed in. */
  showSession: () => void;
}

/** The attach rule and the attach itself, for the Files page's viewer. */
export function sessionAttach(deps: SessionAttachDeps): ShelfAttach {
  const canAttach = (): boolean => {
    const id = deps.route.openId;
    if (id === null || deps.route.isGuest) {
      return false;
    }
    const session = deps.store.get(id);
    return session !== null && session.status !== "exited";
  };
  return {
    canAttach,
    onAttach: (item: ShelfItem) => {
      // Leaving Files detaches the terminal, and showing the session only
      // schedules its re-attach on a zero-delay timer. The text is typed on
      // a timer queued after that one, so it lands once the session is open.
      deps.showSession();
      globalThis.setTimeout(() => {
        deps.typeText(attachmentText(item.path ?? item.name));
      }, 0);
    },
  };
}
