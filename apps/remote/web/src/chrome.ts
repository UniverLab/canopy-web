// SPDX-License-Identifier: Apache-2.0
// The app chrome: the sticky topbar (banner home, account menu, host
// chip with its metrics strip, and a Disconnect icon button that the
// phone row keeps beside the host chip), the connection banner, the
// pair form's host options, and the one sign-out control — the header
// account menu on every signed-in route. The shell owns the state; this
// module only paints and wires it.

import "./topbar-phone.css";
import { icon, type RemoteIconName } from "./icons-dom.js";
import { presenceText } from "./host-status.js";
import type { HostPresence } from "./host-status.js";
import { connectFailMessage } from "./peer.js";
export type { HostPresence };
import type { OnlineHost } from "./relay.js";
import { renderRemoteHomeBanner } from "../../../../packages/look/banner/banner.js";

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** What the topbar paints: the identity, the link, the sign-out state. */
export interface TopbarState {
  login: string | null;
  hostLabel: string;
  presence: HostPresence;
  connectionState: string;
  /** The host chip's link icon: wifi while connected, wifiOff otherwise. */
  link: RemoteIconName;
  signOutError: string | null;
  accountOpen: boolean;
  showDisconnect?: boolean;
  /** Show the fixed Install app entry at the menu's top (owner, installable). */
  showInstall?: boolean;
  /** The host-metrics strip markup; "" until the first frame lands. */
  metricsStrip?: string;
  /** The gear carries a small mark until settings is opened once. */
  gearMark?: boolean;
  /** The notification bell and its unread count; null hides it (no feature, or a guest). */
  bell?: { count: number } | null;
}

/** The unread count as the bell shows it: "9+" from ten on, nothing at zero. */
export function bellCountLabel(count: number): string {
  if (count <= 0) {
    return "";
  }
  return count > 9 ? "9+" : String(count);
}

/** The bell button: a 44 px target with the unread count as a badge. */
export function renderNotifBell(count: number): string {
  const badge = bellCountLabel(count);
  const label = count === 1 ? "Notifications, 1 unread" : `Notifications, ${count} unread`;
  const shown = count === 0 ? "Notifications" : label;
  return (
    `<button type="button" id="notif-bell" class="notif-bell" aria-label="${esc(shown)}" title="Notifications">` +
    `${icon("bell")}` +
    (badge === "" ? "" : `<span class="notif-count" aria-hidden="true">${badge}</span>`) +
    `</button>`
  );
}

/** The Forget confirmation: keys go, pairing goes, the sign-out follows. */
export const FORGET_MESSAGE =
  "Forget this device? This removes the pairing keys from this browser and signs you out.";

/** A sign-out failure, inline where the control sits; empty hides it. */
export function signOutErrorHtml(error: string | null, id: string): string {
  return `<p class="signout-error" id="${id}" role="alert">${error === null ? "" : esc(error)}</p>`;
}

/** The fixed Install app entry at the menu's top; the shell decides rest. */
export function renderInstallMenuButton(): string {
  return `<button type="button" id="install-menu">${icon("download")}<span>Install app</span></button>`;
}

/** The gear opens the settings view; its mark asks once for notifications. */
export function gearHtml(mark: boolean): string {
  return (
    `<button type="button" id="settings-open" class="gear" aria-label="Settings" title="Settings">` +
    `${icon("settings")}` +
    (mark
      ? `<span class="gear-mark" role="img" aria-label="Notifications are off" title="Notifications are off"></span>`
      : "") +
    `</button>`
  );
}

function accountHtml(
  login: string,
  hostLabel: string,
  presence: HostPresence,
  signOutError: string | null,
  open: boolean,
  showInstall: boolean,
): string {
  const host = hostLabel === "" ? "No computer" : hostLabel;
  return (
    `<details class="account" id="account"${open || signOutError !== null ? " open" : ""}>` +
    `<summary class="login chip" aria-label="Account ${esc(login)}" title="Account"><span class="login-name">${esc(login)}</span>${icon("chevronDown")}</summary>` +
    `<div class="account-menu">` +
    `<p class="account-host"><span class="account-host-name">${esc(host)}</span>` +
    `<span class="account-host-state">${esc(presenceText(presence))}</span></p>` +
    `<div class="account-sep" role="separator"></div>` +
    `<button type="button" id="menu-disconnect">${icon("unplug")}<span>Disconnect</span></button>` +
    (showInstall ? renderInstallMenuButton() : "") +
    `<button type="button" id="signout-menu">${icon("logOut")}<span>Sign out</span></button>` +
    `<button type="button" id="forget-menu"><span>Forget this device</span></button>` +
    signOutErrorHtml(signOutError, "signout-error-menu") +
    `</div></details>`
  );
}

/** The header's controls in one row under the logo; empty when there are none. */
function topbarRow(controls: string): string {
  return controls === "" ? "" : `<div class="topbar-row">${controls}</div>`;
}

// Canopy's 10-line header banner + lowercase "remote" tag, without importing graphs art.
export function renderTopbar(state: TopbarState): string {
  const host =
    state.hostLabel === ""
      ? ""
      : `<span class="host chip" title="Host status">` +
        `<span class="icon-slot" id="conn-icon" data-morph="host" aria-hidden="true">${icon(state.link)}</span>` +
        `<span class="host-name">${esc(state.hostLabel)}</span></span>`;
  // The Disconnect icon button rides the phone row beside the host chip
  // on the sessions route; the computer layout hides it by CSS (the user
  // menu carries Disconnect there), so the phone keeps its row as it is.
  const disconnect =
    state.showDisconnect === true
      ? `<button type="button" id="conn-disconnect" class="disconnect" aria-label="Disconnect" title="Disconnect">${icon("x")}<span class="disconnect-label">Disconnect</span></button>`
      : "";
  // The honeycomb's host: the first child of the sticky band, so it
  // rides the stickiness for free; fondo.ts mounts the kit on it after
  // every repaint. Decoration only, like the graphs header band.
  // Phone order is account, bell, host, Disconnect, then the metrics
  // strip as its own item; the computer row reorders these with CSS
  // order only (logo, host, metrics, bell, settings, user menu), so
  // outside the computer layout nothing changes.
  return (
    `<header class="topbar" data-conn="${esc(state.connectionState)}">` +
    `<div class="fondo" id="fondo" aria-hidden="true"></div>` +
    `<div class="topbar-inner">` +
    `<button type="button" id="brand-home" class="brand-home" aria-label="Canopy remote, home">${renderRemoteHomeBanner()}</button>` +
    topbarRow(
      (state.login === null
        ? ""
        : gearHtml(state.gearMark === true) +
          accountHtml(
            state.login,
            state.hostLabel,
            state.presence,
            state.signOutError,
            state.accountOpen,
            state.showInstall === true,
          )) +
        (state.bell === undefined || state.bell === null ? "" : renderNotifBell(state.bell.count)) +
        host +
        disconnect,
    ) +
    (state.metricsStrip ?? "") +
    `</div></header>`
  );
}

export function renderConnBanner(connectionState: string): string {
  const failed = connectionState.startsWith("failed:");
  const unpaired = connectionState === `failed: ${connectFailMessage("unknown_device")}`;
  if (!failed && !connectionState.startsWith("retrying")) {
    return "";
  }
  return (
    `<p class="conn-banner" role="status">${esc(connectionState)} ` +
    (failed ? `<button type="button" id="conn-retry">Retry</button> ` : "") +
    (unpaired ? `<button type="button" id="conn-pair-again">Pair again</button>` : "") +
    `</p>`
  );
}

export function wireConnActions(
  root: HTMLElement,
  callbacks: { onRetry: () => void; onPairAgain: () => void },
): void {
  root.querySelector("#conn-retry")?.addEventListener("click", () => callbacks.onRetry());
  root.querySelector("#conn-pair-again")?.addEventListener("click", () => callbacks.onPairAgain());
}

export function renderHostOptions(online: OnlineHost[], draftHostId: string): string {
  // A host with no live socket is never offered for pairing or
  // connecting: an expired one names the fix, a reconnecting one waits.
  const connectable = online.filter((host) => host.state === undefined);
  if (connectable.length === 0) {
    return `<option value="" selected>No hosts online</option>`;
  }
  if (connectable.length === 1 && connectable[0]) {
    return `<option value="${esc(connectable[0].host_id)}" selected>${esc(connectable[0].label)}</option>`;
  }
  const options = connectable.map(
    (host) =>
      `<option value="${esc(host.host_id)}"${host.host_id === draftHostId ? " selected" : ""}>${esc(host.label)}</option>`,
  );
  const placeholder = draftHostId === "" ? " selected" : "";
  return [`<option value=""${placeholder}>Choose a host…</option>`, ...options].join("");
}

/**
 * Wire the header account menu: Disconnect, install and sign-out, on
 * every view. Forget this device left the menu; the settings screen
 * offers it, while the phone menu keeps its own entry wired here.
 */
export function wireAccount(
  root: HTMLElement,
  callbacks: {
    onSignOut: () => void;
    onDisconnect: () => void;
    onForget: () => void;
    onToggle: (open: boolean) => void;
    onInstall?: () => void;
  },
): void {
  const details = root.querySelector("#account");
  details?.addEventListener("toggle", () => {
    callbacks.onToggle((details as HTMLDetailsElement).open);
  });
  root.querySelector("#menu-disconnect")?.addEventListener("click", () => callbacks.onDisconnect());
  root.querySelector("#install-menu")?.addEventListener("click", () => callbacks.onInstall?.());
  root.querySelector("#signout-menu")?.addEventListener("click", () => callbacks.onSignOut());
  root.querySelector("#forget-menu")?.addEventListener("click", () => {
    if (globalThis.confirm(FORGET_MESSAGE)) {
      callbacks.onForget();
    }
  });
}
