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

/**
 * The localStorage counter of dismiss taps on this browser. The row hides
 * for good after two taps; a missing or unreadable value counts as zero.
 */
export const INSTALL_DISMISS_COUNT_KEY = "canopy.install-dismiss-count";

/** After this many dismiss taps the row never shows on this browser. */
export const INSTALL_DISMISS_LIMIT = 2;

/**
 * The kept `beforeinstallprompt` event, shared by the push section (which
 * records the fired event) and the banner (which runs it). `set` keeps
 * the fired event, `take` hands it out once and forgets it, and `clear`
 * drops it when the app installs.
 */
export class InstallPromptStore {
  private kept: InstallPrompt | null = null;
  private readonly listeners = new Set<() => void>();

  set(prompt: InstallPrompt): void {
    this.kept = prompt;
    this.notify();
  }

  take(): InstallPrompt | null {
    const kept = this.kept;
    this.kept = null;
    this.notify();
    return kept;
  }

  clear(): void {
    this.kept = null;
    this.notify();
  }

  /** Call `fn` whenever the kept prompt is set or cleared; returns the unsubscribe. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    for (const fn of [...this.listeners]) {
      fn();
    }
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

/** How many times the owner dismissed the banner on this browser. */
export function getDismissCount(): number {
  try {
    const raw = storage()?.getItem(INSTALL_DISMISS_COUNT_KEY);
    if (raw === null || raw === undefined) {
      return 0;
    }
    const count = Number.parseInt(raw, 10);
    return Number.isNaN(count) || count < 0 ? 0 : count;
  } catch {
    return 0;
  }
}

/** True after the owner dismissed the banner twice on this browser. */
export function isInstallMuted(): boolean {
  return getDismissCount() >= INSTALL_DISMISS_LIMIT;
}

/** Remember one more dismiss tap; a forgetful storage hides it for now. */
export function recordDismiss(): void {
  try {
    storage()?.setItem(INSTALL_DISMISS_COUNT_KEY, String(getDismissCount() + 1));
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
 * The banner markup: the install button runs the kept prompt where the
 * browser offered one, and opens the home-screen steps sheet on iOS where
 * it offers none. Empty when neither applies; the shell decides the rest
 * (signed in, sessions route, not installed, not muted).
 */
export function renderInstallBanner(model: InstallBannerModel): string {
  if (!model.installable && !model.ios) {
    return "";
  }
  const body =
    `<p>Install Canopy as an app for a full-screen start from your home screen.</p>`;
  const install = `<button type="button" id="install-banner-install">${esc("Install app")}</button> `;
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

/** The banner's install and dismiss buttons. */
export function wireInstallBanner(root: HTMLElement, wiring: InstallBannerWiring): void {
  root.querySelector("#install-banner-install")?.addEventListener("click", () => wiring.onInstall());
  root.querySelector("#install-banner-dismiss")?.addEventListener("click", () => wiring.onDismiss());
}
