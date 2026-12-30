// SPDX-License-Identifier: Apache-2.0
// The session route's public contracts: callbacks the route fires, hooks
// the shell provides, and dependencies the route needs. Split out of
// session-route.ts to keep that file under the size guard.

import type { CatalogStore } from "./catalog.js";
import type { SessionStore } from "./sessions.js";
import type { ShelfHandle } from "./shelf-controller.js";
import type { AttachPending } from "./attach-pending.js";
import type { TerminalFactory } from "./terminal.js";

export interface SessionRouteCallbacks {
  /** Key-bar bytes with the latches applied; the route owns the latches. */
  onKeyPress: (bytes: Uint8Array) => void;
  /** Phone-keyboard bytes with the latches applied. */
  onTerminalInput: (bytes: Uint8Array) => void;
  /** Dictation: send a recording (transcribe parts) / drop an in-flight one. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
  onTranscribeCancel?: (req: string) => boolean;
  /**
   * The device asserts its PTY size for the open session (send
   * resize{id,cols,rows}): the cols × rows that fit this device's panel.
   * Fires on every terminal mount and (debounced) whenever the panel
   * changes, and again after a foreign size on the next tap, key or
   * button press.
   */
  onControlSize: (cols: number, rows: number) => void;
  /** Leaving the session: release the asserted size back to the host. */
  onReleaseSize: () => void;
  /**
   * The Close button's second tap: send kill{req,id} for the open
   * session. False when nothing went out — the route says "Not
   * connected" and re-arms the confirm.
   */
  onKill: (req: string) => boolean;
  onLeaveSession: () => void;
  /** The route mounted on a visible page: send attach for the open session. */
  onAttach: (id: string) => void;
  /** The route unmounted or the page hid: send detach for the open session. */
  onDetach: (id: string) => void;
  /** Send one phone-tunnel frame; false when nothing went out. */
  onTunnelSend?: (data: string) => boolean;
}

export interface SessionRouteHooks {
  header: () => string;
  banner: () => string;
  wireBanner: () => void;
  /** The shell's current route name ("sessions", "session", …). */
  route: () => string;
  /** Open the prompt builder sheet (shell-owned dialogs). */
  openBuilder: () => void;
  /** Open the quick prompts sheet (shell-owned); the Quick tool taps it. */
  openQuickPrompts?: () => void;
  /** Open the copy sheet over the terminal's buffer text. */
  openCopy: (bufferText: (maxLines: number) => string) => void;
}

export interface SessionRouteDeps {
  terminalFactory: TerminalFactory;
  /** The session shelf; without it (or without the feature) no UI. */
  shelf: ShelfHandle | null;
  /** The session list: opening a session clears its owner notification. */
  store?: SessionStore;
  /** The host catalog: its quick_prompts flag gates the Quick tool. */
  catalog?: CatalogStore | null;
  /** Guests never see the mic; the owner shell leaves this unset. */
  guest?: boolean;
  /** The one attachment path: finished uploads and attach taps queue here. */
  attachments?: AttachPending;
}
