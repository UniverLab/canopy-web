// SPDX-License-Identifier: Apache-2.0
// The install banner on the sessions home: a signed-in owner on a phone
// browser sees a short notice with an install button and a dismiss
// button, whatever version the host has. The deferred prompt is the same
// one the notifications row keeps: the browser fires
// `beforeinstallprompt` once, the page prevents the automatic mini-bar
// and keeps the event, and the install button opens the browser's own
// dialog. Where the browser offers none, as on an iPhone, the notice
// gives the home-screen steps instead. Guests never mount this shell.

import type { InstallPrompt } from "./push-view.js";
import { esc } from "./sheet.js";

/** The localStorage flag a dismiss tap sets on this browser. */
export const INSTALL_DISMISSED_KEY = "canopy.install-dismissed";

/**
 * The kept `beforeinstallprompt` event, shared by the notifications row
 * and the banner. `set` keeps the fired event, `take` hands it out once
 * and forgets it, and `clear` drops it when the app installs.
 */
export class InstallPromptStore {
  private kept: InstallPrompt | null = null;

  set(prompt: InstallPrompt): void {
    this.kept = prompt;
  }

  take(): InstallPrompt | null {
    const kept = this.kept;
    this.kept = null;
    return kept;
  }

  clear(): void {
    this.kept = null;
  }

  /** True while the browser has offered installation. */
  get installable(): boolean {
    return this.kept !== null;
  }
}

/** The page-wide kept prompt both the row and the banner read. */
export const sharedInstallPromptStore = new InstallPromptStore();

/**
 * True on a phone browser: a coarse primary pointer, or a mobile user
 * agent. The agent alone misses tablets with desktop agents, and the
 * pointer alone misses phones with a mouse paired.
 */
export function isPhoneBrowser(): boolean {
  try {
    if (
      typeof globalThis.matchMedia === "function" &&
      globalThis.matchMedia("(pointer: coarse)").matches
    ) {
      return true;
    }
  } catch {
    // Fall through to the user agent.
  }
  try {
    const agent = globalThis.navigator?.userAgent ?? "";
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(agent)) {
      return true;
    }
  } catch {
    // A page that cannot read its agent is not a phone browser.
  }
  return false;
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** True after the owner dismissed the banner on this browser. */
export function isBannerDismissed(): boolean {
  try {
    return storage()?.getItem(INSTALL_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remember the dismiss tap; a forgetful storage only hides it for now. */
export function dismissBanner(): void {
  try {
    storage()?.setItem(INSTALL_DISMISSED_KEY, "1");
  } catch {
    // A page that cannot remember still hides the banner this visit.
  }
}

export interface InstallBannerModel {
  /** The browser offered installation and the page kept the prompt. */
  installable: boolean;
  /** An iPhone or iPad browser tab: steps instead of a button. */
  ios: boolean;
}

/**
 * The banner markup: the install button where the browser offered one,
 * the home-screen steps on iOS where it offers none. Empty when neither
 * applies; the shell decides the rest (signed in, sessions route, not
 * installed, not dismissed).
 */
export function renderInstallBanner(model: InstallBannerModel): string {
  if (!model.installable && !model.ios) {
    return "";
  }
  const body = model.ios
    ? `<p>To install Canopy on your iPhone or iPad: open this page in Safari, ` +
      `tap Share, then Add to Home Screen, and open the app from there.</p>`
    : `<p>Install Canopy as an app for a full-screen start from your home screen.</p>`;
  const install = model.ios
    ? ""
    : `<button type="button" id="install-banner-install">${esc("Install app")}</button> `;
  return (
    `<section class="install-banner" aria-label="${esc("Install app")}">` +
    body +
    `<p>${install}<button type="button" id="install-banner-dismiss">${esc("Not now")}</button></p>` +
    `</section>`
  );
}

export interface InstallBannerWiring {
  onInstall: () => void;
  onDismiss: () => void;
}

/** The banner's buttons; absent buttons (the iOS steps) wire nothing. */
export function wireInstallBanner(root: HTMLElement, wiring: InstallBannerWiring): void {
  root.querySelector("#install-banner-install")?.addEventListener("click", () => wiring.onInstall());
  root.querySelector("#install-banner-dismiss")?.addEventListener("click", () => wiring.onDismiss());
}
