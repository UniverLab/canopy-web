// SPDX-License-Identifier: Apache-2.0
// The fixed Install app entry in the header account menu, plus the
// one-time install banner above the session list. Both share one kept
// install prompt: the menu entry shows on every signed-in route while the
// page is not installed and the browser offers installation (or the device
// is an iPhone or iPad, where installation is done by hand), ignoring the
// banner's dismiss counter; the banner keeps its own sessions-route, mute
// and dismiss rules. Guests never reach this: they have no menu entry.

import { renderInstallMenuButton } from "./chrome.js";
import {
  isInstallMuted,
  recordDismiss,
  renderInstallBanner,
  sharedInstallPromptStore,
  wireInstallBanner,
} from "./install-banner.js";
import type { InstallPromptStore } from "./install-banner.js";
import { isInstalledApp, isIOSBrowser } from "./push-view.js";
import type { InstallPrompt } from "./push-view.js";
import { Sheet } from "./sheet.js";

/** The shell state the control reads; every getter stays lazy. */
export interface InstallControlState {
  login: () => string | null;
  route: () => string;
  render: () => void;
  closeAccount: () => void;
}

export class InstallControl {
  private readonly onBeforeInstall = (event: Event): void => {
    event.preventDefault();
    this.prompts.set(event as unknown as InstallPrompt);
    this.sync();
  };

  private readonly onInstalled = (): void => {
    this.prompts.clear();
    this.sync();
  };

  private readonly onStandaloneChange = (): void => {
    if (this.standaloneQuery?.matches === true || isInstalledApp()) {
      this.prompts.clear();
    }
    this.sync();
  };

  private standaloneQuery: MediaQueryList | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly state: InstallControlState,
    private readonly prompts: InstallPromptStore = sharedInstallPromptStore,
  ) {
    if (typeof globalThis.window !== "undefined") {
      globalThis.window.addEventListener("beforeinstallprompt", this.onBeforeInstall);
      globalThis.window.addEventListener("appinstalled", this.onInstalled);
    }
    try {
      const query = globalThis.matchMedia?.("(display-mode: standalone)");
      if (typeof query?.addEventListener === "function") {
        this.standaloneQuery = query;
        query.addEventListener("change", this.onStandaloneChange);
      }
    } catch {
      // A page that cannot query the display mode still installs by event.
    }
  }

  /** True while the owner may install: signed in, not installed, with a
   * way to install — the browser's kept prompt, or the iOS hand steps. */
  canInstall(): boolean {
    if (this.state.login() === null || isInstalledApp()) {
      return false;
    }
    return this.prompts.installable || isIOSBrowser();
  }

  /** The menu entry shows wherever the menu exists while installing is
   * possible; unlike the banner it ignores dismisses and routes. */
  showMenu(): boolean {
    return this.canInstall();
  }

  /** The banner keeps its own rules: sessions route, not muted. */
  bannerHtml(): string {
    if (this.state.route() !== "sessions" || !this.canInstall() || isInstallMuted()) {
      return "";
    }
    return renderInstallBanner({ installable: this.prompts.installable, ios: isIOSBrowser() });
  }

  /** Wire the banner's install and dismiss buttons after the home paints. */
  wireBanner(): void {
    wireInstallBanner(this.root, {
      onInstall: () => this.install(),
      onDismiss: () => {
        recordDismiss();
        this.state.render();
      },
    });
  }

  /** Run the kept browser prompt, or the hand steps on iPhone and iPad. */
  install(): void {
    // The take already hides the banner and the menu entry; the repaint
    // lands once the browser dialog settles.
    const kept = this.prompts.take();
    if (kept === null) {
      if (!isIOSBrowser()) {
        return;
      }
      const sheet = new Sheet({ kind: "install", title: "Install app" }, () => sheet.close());
      const body = sheet.mount(this.root);
      body.innerHTML =
        `<p>To install Canopy on your iPhone or iPad: open this page in Safari, ` +
        `tap Share, then Add to Home Screen, and open the app from there.</p>`;
      return;
    }
    void (async () => {
      try {
        await kept.prompt();
        await kept.userChoice;
      } catch {
        // A rejected prompt still leaves the entry taken and hidden.
      }
      this.sync();
    })();
  }

  /** The menu entry tap: the menu closes, the install starts. */
  onMenuClick(): void {
    this.state.closeAccount();
    this.install();
  }

  /** Refresh after an install event: a full repaint on the sessions home,
   * an in-place menu patch elsewhere so no other view tears down. */
  sync(): void {
    if (this.state.route() === "sessions") {
      this.state.render();
      return;
    }
    const menu = this.root.querySelector(".account-menu");
    if (menu === null) {
      return;
    }
    const existing = menu.querySelector("#install-menu");
    if (!this.showMenu()) {
      existing?.remove();
      return;
    }
    if (existing !== null) {
      return;
    }
    const signout = menu.querySelector("#signout-menu");
    const slot = document.createElement("span");
    slot.innerHTML = renderInstallMenuButton();
    const button = slot.firstElementChild;
    if (button === null) {
      return;
    }
    if (signout !== null) {
      signout.before(button);
    } else {
      menu.append(button);
    }
    button.addEventListener("click", () => this.onMenuClick());
  }

  /** Drop the install listeners; the shell calls this on dispose. */
  dispose(): void {
    if (typeof globalThis.window !== "undefined") {
      globalThis.window.removeEventListener("beforeinstallprompt", this.onBeforeInstall);
      globalThis.window.removeEventListener("appinstalled", this.onInstalled);
    }
    try {
      this.standaloneQuery?.removeEventListener("change", this.onStandaloneChange);
    } catch {
      // A page that cannot unlisten is going away anyway.
    }
    this.standaloneQuery = null;
  }
}
