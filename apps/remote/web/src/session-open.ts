// SPDX-License-Identifier: Apache-2.0
// Opening the session a message is about: a session the host still lists
// shows; one it no longer lists opens the sessions home with the "That
// session is gone." note. Shared by the real Remote and the simulated host
// so both take the same route.

import { armSessionGoneNote } from "./session-gone.js";

export interface MessageSessionDeps {
  /** True when the session is on the host's list (or the list is not read yet). */
  isKnown: (sessionId: string) => boolean;
  /** Shows the session's view. */
  showSession: (sessionId: string) => void;
  /** Shows the sessions home. */
  showSessions: () => void;
}

/** Opens a message's session, or the home with the note when it is gone. Always true. */
export function openMessageSession(sessionId: string, deps: MessageSessionDeps): boolean {
  if (deps.isKnown(sessionId)) {
    deps.showSession(sessionId);
  } else {
    armSessionGoneNote();
    deps.showSessions();
  }
  return true;
}
