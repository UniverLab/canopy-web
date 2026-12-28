// SPDX-License-Identifier: Apache-2.0
// The connected host's presence, read from the last `hosts` frame, and the
// one line the sessions home shows when that host's sign-in expired: the
// command to run on the host and its copy button, because then the user
// must act. Everything else about the host (name, state, sign-in length,
// app version) lives in the settings view. Nothing here connects or fetches:
// the state paints from the shell's home state, the same `hosts` frames.

import type { OnlineHost } from "./relay.js";
import { copyText, TERM_COPY_FAILURE } from "./term-copy.js";

/** The remote app version, kept beside the root package.json version. */
export const REMOTE_APP_VERSION = "0.3.0";

/** The connected host's presence in the last `hosts` frame. */
export type HostPresence = "online" | "offline" | "needs_login" | "reconnecting";

export function hostPresence(hostId: string, online: OnlineHost[]): HostPresence {
  const entry = online.find((host) => host.host_id === hostId);
  if (entry?.state === "needs_login") {
    return "needs_login";
  }
  if (entry?.state === "reconnecting") {
    return "reconnecting";
  }
  return entry ? "online" : "offline";
}

/** The presence as the settings view words it. */
export function presenceText(presence: HostPresence): string {
  if (presence === "online") {
    return "online";
  }
  if (presence === "needs_login") {
    return "sign-in expired";
  }
  return presence === "reconnecting" ? "reconnecting" : "offline";
}

/** What the home's expired notice reads: the shell's state, nothing fetched. */
export interface HostStatusState {
  login: string | null;
  hostId: string;
  hostLabel: string;
  online: OnlineHost[];
}

/** The expired-sign-in block, or "" while the host is fine. */
export function renderExpiredNotice(state: HostStatusState): string {
  if (hostPresence(state.hostId, state.online) !== "needs_login") {
    return "";
  }
  // The fix in words and a copy button: the entry views' line, word for word.
  return (
    `<p class="host-expired" id="host-expired" role="status">This host's sign-in expired. On the host, run: ` +
    `<code>canopy remote login</code> <button type="button" data-copy="canopy remote login"><span>Copy</span></button></p>`
  );
}

/** The home's slot for the notice: always present, filled only when expired. */
export function renderExpiredSlot(state: HostStatusState): string {
  return `<div id="host-expired-slot">${renderExpiredNotice(state)}</div>`;
}

export function wireHostStatus(
  root: ParentNode,
  copy: (text: string) => Promise<boolean> = copyText,
): void {
  // The expired-sign-in Copy button: the command stays visible so it can
  // still be copied by hand on failure.
  for (const button of root.querySelectorAll<HTMLButtonElement>("#host-expired-slot [data-copy]")) {
    button.addEventListener("click", () => {
      const command = button.getAttribute("data-copy") ?? "";
      const label = button.querySelector("span");
      void copy(command).then((ok) => {
        if (label === null) {
          return;
        }
        label.textContent = ok ? "Copied" : TERM_COPY_FAILURE;
        if (ok) {
          setTimeout(() => {
            label.textContent = "Copy";
          }, 2000);
        }
      });
    });
  }
}

/**
 * Repaint the expired notice in place from the latest `hosts` frame. A
 * full render would tear down the open sheets mounted under the root, so
 * only the slot is rewritten. No-op when the home has no slot.
 */
export function refreshHostStatus(root: ParentNode, state: HostStatusState): void {
  const slot = root.querySelector("#host-expired-slot");
  if (slot) {
    slot.innerHTML = renderExpiredNotice(state);
    wireHostStatus(root);
  }
}

/** The notice's hooks for the home route: markup plus wiring, never a connect. */
export function hostStatusHooks(
  root: ParentNode,
  getState: () => HostStatusState,
): { expiredHtml: () => string; wireExpired: () => void } {
  return {
    expiredHtml: () => renderExpiredSlot(getState()),
    wireExpired: () => wireHostStatus(root),
  };
}
