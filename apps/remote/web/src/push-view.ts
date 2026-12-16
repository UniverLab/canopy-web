// SPDX-License-Identifier: Apache-2.0
// The sessions home's notification row and install guidance: the owner's
// per-host push toggle plus, where the browser offers it, the install
// button — and on an iPhone or iPad outside the installed app, the
// home-screen steps instead, since iOS delivers pushes only to the app
// on the home screen. Guests never mount this: their shell is separate.

import type { PushStatus } from "./push.js";
import "./push.css";
import { esc } from "./sheet.js";

/** A deferred install prompt the browser fired and the page kept. */
export interface InstallPrompt {
  prompt: () => Promise<void>;
}

/** Everything the row paints, decided by the shell from live state. */
export interface PushRowModel {
  /** False until an owner's hello carries the push feature: no markup. */
  supported: boolean;
  status: PushStatus;
  note: string | null;
  /** An iPhone/iPad browser tab, not the installed app. */
  iosNeedsInstall: boolean;
  /** The browser offered installation and the page kept the prompt. */
  installable: boolean;
  /** The app runs installed: no install hint ever shows. */
  installed: boolean;
  hostLabel: string;
}

/** True on an iPhone, iPad or iPod touch, touch-Macs included. */
export function isIOSBrowser(): boolean {
  try {
    const nav = globalThis.navigator;
    if (!nav) {
      return false;
    }
    if (/iPad|iPhone|iPod/.test(nav.userAgent ?? "")) {
      return true;
    }
    return nav.platform === "MacIntel" && nav.maxTouchPoints > 1;
  } catch {
    return false;
  }
}

/** True while the page runs as the installed app. */
export function isInstalledApp(): boolean {
  try {
    const nav = globalThis.navigator as Navigator & { standalone?: boolean };
    if (nav?.standalone === true) {
      return true;
    }
    return globalThis.matchMedia?.("(display-mode: standalone)").matches === true;
  } catch {
    return false;
  }
}

function toggleLabel(status: PushStatus): string {
  if (status === "on") {
    return "Turn off";
  }
  if (status === "busy") {
    return "Working…";
  }
  return "Turn on";
}

// The row paints the controller's exact state: a working toggle disables
// itself, and every note — a refusal, a blocked permission, a dismissed
// prompt — reads below it instead of failing silently.
export function renderPushRow(model: PushRowModel): string {
  if (!model.supported) {
    return "";
  }
  const stateText =
    model.status === "on"
      ? "On for this host"
      : model.status === "busy"
        ? "Working…"
        : model.status === "blocked"
          ? "Blocked"
          : "Off for this host";
  const toggle =
    model.iosNeedsInstall
      ? `<p class="push-note">Notifications on iPhone and iPad need Canopy on the home screen: ` +
        `open this page in Safari, tap Share, then Add to Home Screen, and open the app from there.</p>`
      : `<p><button type="button" id="push-toggle"${
          model.status === "busy" ? " disabled" : ""
        }>${toggleLabel(model.status)}</button></p>`;
  const install =
    model.installed || !model.installable
      ? ""
      : `<p><button type="button" id="push-install">Install app</button></p>`;
  const note = model.note === null ? "" : `<p class="push-note" role="status">${esc(model.note)}</p>`;
  return (
    `<section class="push-row" aria-label="Notifications">` +
    `<h3>Notifications</h3>` +
    `<p class="push-state">${esc(stateText)} · ${esc(model.hostLabel)}</p>` +
    toggle +
    note +
    install +
    `</section>`
  );
}

export interface PushRowWiring {
  onToggle: () => void;
  onInstall: () => void;
}

/** The row's two buttons; absent buttons (hidden states) wire nothing. */
export function wirePushRow(root: HTMLElement, wiring: PushRowWiring): void {
  root.querySelector("#push-toggle")?.addEventListener("click", () => wiring.onToggle());
  root.querySelector("#push-install")?.addEventListener("click", () => wiring.onInstall());
}
