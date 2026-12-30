// SPDX-License-Identifier: Apache-2.0
// The screens a visitor meets before a terminal exists: Sign in, Pair and
// Choose a host. Each owns its markup and its wiring; the shell owns the
// route and the state, and lends these views one accessor per field they
// paint or change. A pairing complaint and a changed host list repaint
// from the shell, so the views never render themselves.

import { armSessionHint, takeSessionExpiredNotice } from "./auth.js";
import { renderHostOptions } from "./chrome.js";
import { rememberOwnerPairReturn } from "./entry-path.js";
import { REMOTE_FOOTER } from "./footer.js";
import { renderHomeStoryHtml, wireHomeStory } from "./home-story.js";
import type { OnlineHost } from "./relay.js";
import { TERM_COPY_FAILURE, copyText } from "./term-copy.js";
import type { PairSubmit } from "./ui.js";

/** The pair form's three fields, as the shell keeps them between repaints. */
export interface PairDraft {
  code: string;
  hostId: string;
  label: string;
}

/** What these views read from the shell, and the two changes they ask for. */
export interface EntryViewHooks {
  /** The shell's topbar markup; the screens ride below it. */
  header: () => string;
  online: () => OnlineHost[];
  paired: () => { host_id: string; label: string }[];
  /** The draft the fields should carry when the form paints. */
  draft: () => PairDraft;
  /** Save the form's live field values into the shell's draft. */
  snapshotDraft: () => void;
  pairError: () => string | null;
  pairBusy: () => boolean;
  /** A complaint about the form; the shell shows it on the next paint. */
  setPairError: (message: string | null) => void;
  /** The form is valid: the shell clears the error and pairs. */
  onPair: (submit: PairSubmit) => void;
  onConnect: (hostId: string) => void;
  onPairAgain: () => void;
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderSignIn(root: HTMLElement, hooks: EntryViewHooks): void {
  // A session that died mid-pair still holds the form's draft in the shell:
  // keep the live code for the sign-in trip back. Blank drafts store
  // nothing, and the key is never cleared here.
  if (hooks.draft().code.trim() !== "") {
    rememberOwnerPairReturn(hooks.draft().code);
  }
  // One-time: an expired session arms it on the way out, the first paint
  // after that shows it, and every later visit reads clean.
  const expired = takeSessionExpiredNotice();
  root.innerHTML = `${hooks.header()}${renderHomeStoryHtml(expired)}${REMOTE_FOOTER}`;
  wireHomeStory(root, () => {
    // Arm the session hint before leaving for /auth/login: the OAuth
    // landing sets the HttpOnly cookie this page cannot see, so the trip
    // back must fetch /auth/me. A cancelled login self-heals — the next
    // 401 clears the hint again.
    armSessionHint();
    globalThis.location.href = "/auth/login";
  });
}

export function renderPair(root: HTMLElement, hooks: EntryViewHooks): void {
  const draft = hooks.draft();
  // A host with no live socket is never offered for pairing: the form
  // sees only connectable hosts, so it reads "No hosts online" like a
  // quiet room instead of submitting against an unreachable host.
  const online = hooks.online().filter((host) => host.state === undefined);
  const busy = hooks.pairBusy();
  const error = hooks.pairError();
  root.innerHTML = `
    ${hooks.header()}
    <main class="pair">
      <h2>Pair this browser</h2>
      <p>Enter the pairing code shown by canopy.</p>
      <form id="pair-form">
        <label>Pairing code
          <input id="pair-code" name="code" autocomplete="off" autocapitalize="characters"
            spellcheck="false" value="${esc(draft.code)}"${busy ? " disabled" : ""}>
        </label>
        <p class="pair-hint">Run <code>canopy remote pair</code> on your machine to get a code</p>
        <label>Host
          <select id="pair-host" name="host"${busy || online.length === 0 ? " disabled" : ""}>
            ${renderHostOptions(online, draft.hostId)}
          </select>
        </label>
        <label>Device label
          <input id="pair-label" name="label" autocomplete="off" value="${esc(draft.label)}"${busy ? " disabled" : ""}>
        </label>
        <p id="pair-error" role="alert">${error === null ? "" : esc(error)}</p>
        <button type="submit" class="primary"${busy ? " disabled" : ""}>${busy ? "Pairing…" : "Pair"}</button>
      </form>
    </main>
    ${REMOTE_FOOTER}`;
  root.querySelector<HTMLFormElement>("#pair-form")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    hooks.snapshotDraft();
    const live = hooks.draft();
    if (online.length === 0 || live.hostId === "") {
      hooks.setPairError(online.length === 0 ? "No hosts online" : "Choose a host");
      return;
    }
    if (live.code.trim() === "") {
      hooks.setPairError("Enter the pairing code");
      return;
    }
    hooks.onPair({ hostId: live.hostId, code: live.code, label: live.label });
  });
}

export function renderHosts(root: HTMLElement, hooks: EntryViewHooks): void {
  // Each paired host meets the live list by id: only a host with a live
  // socket is offered for connection — an expired one names the fix, a
  // reconnecting one waits instead.
  const onlineById = new Map(hooks.online().map((host) => [host.host_id, host]));
  const rows = hooks
    .paired()
    .map((host) => {
      if (onlineById.get(host.host_id)?.state === "needs_login") {
        return `<li><span>${esc(host.label)}</span>
          <p class="host-expired">This host's sign-in expired. On the host, run: <code>canopy remote login</code> <button type="button" data-copy="canopy remote login"><span>Copy</span></button></p></li>`;
      }
      if (onlineById.get(host.host_id)?.state !== undefined) {
        return `<li><span>${esc(host.label)}</span>
          <span class="host-reconnecting">reconnecting</span></li>`;
      }
      return `<li><span>${esc(host.label)}</span>
          <button type="button" data-connect="${esc(host.host_id)}">Connect</button></li>`;
    })
    .join("");
  root.innerHTML = `
    ${hooks.header()}
    <main class="hosts">
      <h2>Choose a host</h2>
      <ul id="host-list">${rows}</ul>
      <p><button type="button" id="pair-new">Pair a new host</button></p>
    </main>
    ${REMOTE_FOOTER}`;
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-connect]")) {
    button.addEventListener("click", () => {
      const hostId = button.getAttribute("data-connect");
      if (hostId) {
        hooks.onConnect(hostId);
      }
    });
  }
  // The expired-sign-in Copy button, like the draft toolbar's: the command
  // stays visible so it can still be copied by hand on failure.
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    button.addEventListener("click", () => {
      const command = button.getAttribute("data-copy") ?? "";
      const label = button.querySelector("span");
      void copyText(command).then((ok) => {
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
  root.querySelector("#pair-new")?.addEventListener("click", () => hooks.onPairAgain());
}
