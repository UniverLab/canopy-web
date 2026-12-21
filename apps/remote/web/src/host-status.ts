// SPDX-License-Identifier: Apache-2.0
// The sessions home's status/config card: the connected host and its state,
// the sign-in session hint and the remote app version. It sits above the
// session list and paints from the shell's state — the same `hosts`
// metadata frames the entry views read — so it adds no polling. The card
// never connects: tapping the host row scrolls to the session list below,
// and a `needs_login` host names the fix with the entry views' copy button
// instead of a Connect button.

import type { OnlineHost } from "./relay.js";
import { copyText, TERM_COPY_FAILURE } from "./term-copy.js";

/** The remote app version, kept beside the root package.json version. */
export const REMOTE_APP_VERSION = "0.3.0";

/** The connected host's presence in the last `hosts` frame. */
export type HostPresence = "online" | "offline" | "needs_login";

export function hostPresence(hostId: string, online: OnlineHost[]): HostPresence {
  const entry = online.find((host) => host.host_id === hostId);
  if (entry?.state === "needs_login") {
    return "needs_login";
  }
  return entry ? "online" : "offline";
}

/** What the status card paints: the shell's home state, nothing fetched. */
export interface HostStatusState {
  login: string | null;
  hostId: string;
  hostLabel: string;
  online: OnlineHost[];
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderHostStatus(state: HostStatusState): string {
  const presence = hostPresence(state.hostId, state.online);
  const name = state.hostLabel === "" ? state.hostId : state.hostLabel;
  const stateText =
    presence === "online" ? "online" : presence === "needs_login" ? "sign-in expired" : "offline";
  const dot = presence === "online" ? "dot-run" : "dot-dead";
  // A host whose sign-in expired names the fix where the Connect button
  // would be — the entry views' line and copy button, word for word.
  const config =
    presence === "needs_login"
      ? `<p class="host-expired">This host's sign-in expired. On the host, run: <code>canopy remote login</code> <button type="button" data-copy="canopy remote login"><span>Copy</span></button></p>`
      : `<p class="host-status-line">${state.login === null ? "Signed out" : "Signed in · sign-in lasts 30 days"}</p>`;
  return (
    `<section class="host-status" id="host-status" aria-label="Host status">` +
    `<button type="button" class="host-status-row" id="host-status-open">` +
    `<span class="dot ${dot}" aria-hidden="true"></span>` +
    `<span class="host-status-main"><span class="host-status-name">${esc(name)}</span>` +
    `<span class="host-status-sub">${esc(stateText)}</span></span>` +
    `</button>` +
    config +
    `<p class="host-status-line">Remote app v${esc(REMOTE_APP_VERSION)}</p>` +
    `</section>`
  );
}

export function wireHostStatus(
  root: ParentNode,
  copy: (text: string) => Promise<boolean> = copyText,
): void {
  // The host row opens the session list below it — a scroll, never a
  // connection: this section carries no connect callback at all.
  root.querySelector("#host-status-open")?.addEventListener("click", () => {
    root.querySelector("#session-list")?.scrollIntoView?.();
  });
  // The expired-sign-in Copy button, like the hosts screen's: the command
  // stays visible so it can still be copied by hand on failure.
  for (const button of root.querySelectorAll<HTMLButtonElement>("#host-status [data-copy]")) {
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
 * Repaint the status card in place from the latest `hosts` frame. A full
 * render would tear down the open sheets mounted under the root, so the
 * card is patched where it sits and rewired. No-op when the card is absent.
 */
export function refreshHostStatus(root: ParentNode, state: HostStatusState): void {
  const current = root.querySelector("#host-status");
  if (current) {
    current.outerHTML = renderHostStatus(state);
    wireHostStatus(root);
  }
}

/** The card's hooks for the home route: markup plus wiring, never a connect. */
export function hostStatusHooks(
  root: ParentNode,
  getState: () => HostStatusState,
): { statusHtml: () => string; wireStatus: () => void } {
  return {
    statusHtml: () => renderHostStatus(getState()),
    wireStatus: () => wireHostStatus(root),
  };
}
