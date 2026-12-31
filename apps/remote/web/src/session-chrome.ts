// SPDX-License-Identifier: Apache-2.0
// Session-view chrome helpers.

import type { RemoteIconName } from "./icons-dom.js";

/** Link icon for connection state. */
export function sessionLinkIcon(connected: boolean): RemoteIconName {
  return connected ? "wifi" : "wifiOff";
}

/** Sync the in-session Files badge. */
export function syncSessionFilesTab(
  sessionRoute: boolean,
  shelf: { unseenTotal(): number; enabled(): boolean } | null,
  pane: { syncFilesTab(unseen: number, enabled: boolean): void },
): void {
  if (!sessionRoute || !shelf) {
    return;
  }
  pane.syncFilesTab(shelf.unseenTotal(), shelf.enabled());
}

/** Sync the session header across layouts. */
export function syncSessionHeader(
  root: Element,
  sessionRoute: boolean,
  desktop: boolean,
  header: () => string,
): void {
  if (!sessionRoute || !root.querySelector("#swipe-session-view")) {
    return;
  }
  const bar = root.querySelector(":scope > .topbar");
  if (desktop && !bar) {
    root.insertAdjacentHTML("afterbegin", header());
  } else if (!desktop && bar) {
    bar.remove();
  }
}
