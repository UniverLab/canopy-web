// SPDX-License-Identifier: Apache-2.0
// The sessions home's notification row: the owner's per-host push toggle,
// and on an iPhone or iPad outside the installed app, the home-screen
// steps instead, since iOS delivers pushes only to the app on the home
// screen. Installing the app lives in the separate install notice above
// the session list. Guests never mount this: their shell is separate.

import type { KindsModel } from "./push-kinds.js";
import type { PushStatus } from "./push.js";
import "./push.css";
import { esc } from "./sheet.js";
import { switchButton } from "./push-kinds-view.js";

/**
 * A deferred install prompt the browser fired and the page kept. The
 * install banner runs `prompt` and then settles `userChoice` with the
 * browser dialog's outcome.
 */
export interface InstallPrompt {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** Everything the row paints, decided by the shell from live state. */
export interface PushRowModel {
  /** False until an owner's hello carries the push feature: no markup. */
  supported: boolean;
  status: PushStatus;
  note: string | null;
  /** An iPhone/iPad browser tab, not the installed app. */
  iosNeedsInstall: boolean;
  hostLabel: string;
  /** The per-kind switches; absent or null while the host does not announce them. */
  kinds?: KindsModel | null;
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

/** The general switch: on when the host has push for this device, busy while a request is in flight. */
function generalSwitch(status: PushStatus): string {
  const on = status === "on";
  const state = status === "busy" ? "Working…" : on ? "On" : "Off";
  return switchButton({ label: "Notifications", id: "push-toggle", checked: on, disabled: status === "busy", state });
}

/** The computer layout's switch: the thumb alone, named for readers, no repeated Off text. */
function desktopSwitch(status: PushStatus): string {
  const on = status === "on";
  const lock = status === "busy" ? ` disabled aria-disabled="true"` : "";
  return (
    `<button type="button" role="switch" class="pk-switch" id="push-toggle"` +
    ` aria-checked="${on}" aria-label="Notifications"${lock}><i></i></button>`
  );
}

// The row paints the controller's exact state: a working toggle disables
// itself, and every note — a refusal, a blocked permission, a dismissed
// prompt — reads below it instead of failing silently.
export function renderPushRow(model: PushRowModel, desktop = false): string {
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
  if (desktop && !model.iosNeedsInstall) {
    const toggle = desktopSwitch(model.status);
    const note = model.note === null ? "" : `<p class="push-note" role="status">${esc(model.note)}</p>`;
    return (
      `<section class="push-row" aria-label="Notifications">` +
      `<div class="push-head"><h3>Notifications</h3>${toggle}</div>` +
      `<p class="push-about">Covers graphs, files sent by agents and messages from agents.</p>` +
      `<p class="push-state">${esc(stateText)} · ${esc(model.hostLabel)}</p>` +
      note +
      `</section>`
    );
  }
  const toggle =
    model.iosNeedsInstall
      ? `<p class="push-note">Notifications on iPhone and iPad need Canopy on the home screen: ` +
        `open this page in Safari, tap Share, then Add to Home Screen, and open the app from there.</p>`
      : generalSwitch(model.status);
  const note = model.note === null ? "" : `<p class="push-note" role="status">${esc(model.note)}</p>`;
  return (
    `<section class="push-row" aria-label="Notifications">` +
    `<h3>Notifications</h3>` +
    `<p class="push-about">Covers graphs, files sent by agents and messages from agents.</p>` +
    `<p class="push-state">${esc(stateText)} · ${esc(model.hostLabel)}</p>` +
    toggle +
    note +
    `</section>`
  );
}

export interface PushRowWiring {
  onToggle: () => void;
}

/** The row's toggle button; a hidden toggle wires nothing. */
export function wirePushRow(root: HTMLElement, wiring: PushRowWiring): void {
  root.querySelector("#push-toggle")?.addEventListener("click", () => wiring.onToggle());
}
