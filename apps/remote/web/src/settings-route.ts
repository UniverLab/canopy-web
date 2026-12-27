// SPDX-License-Identifier: Apache-2.0
// The settings route: the gear in the signed-in header opens it at its own
// address (`?settings`, pushed onto the history), so the phone's back button
// closes it. The shell owns the route and the render; this class owns the
// address, the popstate close, the gear's mark and the settings markup's
// wiring. The gear's mark stays until settings was opened once, and only
// while notifications could still be turned on for this host.

import { hostHasMcp, wireAiChats } from "./ai-chats-section.js";
import { REMOTE_FOOTER } from "./footer.js";
import { sharedInstallPromptStore } from "./install-banner.js";
import { hostPresence } from "./host-status.js";
import type { OnlineHost } from "./relay.js";
import type { PushController } from "./push.js";
import { PushSection } from "./push-section.js";
import { InstallWatch } from "./settings-install.js";
import { renderSettings } from "./settings-view.js";
import type { SettingsModel } from "./settings-view.js";
import { resetOnboarding } from "./swipe-pane.js";

/** The query that marks the settings address. */
export const SETTINGS_QUERY = "settings";

/** The localStorage key that records settings was opened once. */
export const SETTINGS_OPENED_KEY = "canopy.settings.opened";

export interface SettingsRouteHooks {
  header: () => string;
  banner: () => string;
  wireBanner: () => void;
  login: () => string | null;
  hostId: () => string;
  hostLabel: () => string;
  online: () => OnlineHost[];
  canInstall: () => boolean;
  install: () => void;
  /** Show the settings route (shell-owned route and render). */
  show: () => void;
  /** Settings closed: the sessions home comes back (shell-owned). */
  closed: () => void;
}

/** True when the address carries the settings query. */
export function isSettingsUrl(search: string = globalThis.location?.search ?? ""): boolean {
  return new URLSearchParams(search).has(SETTINGS_QUERY);
}

function readOpened(): boolean {
  try {
    return globalThis.localStorage?.getItem(SETTINGS_OPENED_KEY) !== null;
  } catch {
    return false;
  }
}

function markOpened(): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_OPENED_KEY, "1");
  } catch {
    // A blocked store repeats the mark next visit: harmless.
  }
}

export class SettingsRoute {
  /** True while the settings view is the route on screen. */
  private active = false;
  private readonly pushSection: PushSection;
  private readonly push: PushController | null;
  private readonly root: HTMLElement;
  private readonly hooks: SettingsRouteHooks;
  // The install section follows the kept prompt and the install event while shown.
  private readonly install = new InstallWatch(sharedInstallPromptStore, () => {
    if (this.active) {
      this.mount();
    }
  });

  // Back (or forward) past the settings entry closes the view.
  private readonly onPop = (): void => {
    if (this.active && !isSettingsUrl()) {
      this.active = false;
      this.install.stop();
      this.hooks.closed();
    }
  };

  constructor(root: HTMLElement, push: PushController | null, hooks: SettingsRouteHooks) {
    this.root = root;
    this.push = push;
    this.hooks = hooks;
    this.pushSection = new PushSection(root, push, {
      hostId: hooks.hostId,
      hostLabel: hooks.hostLabel,
    });
    globalThis.addEventListener("popstate", this.onPop);
  }

  /** Whether the settings view is on screen. */
  isOpen(): boolean {
    return this.active;
  }

  /** The gear's mark: this host can take notifications and settings was never opened. */
  gearMark(): boolean {
    const hostId = this.hooks.hostId();
    if (this.push === null || hostId === "" || readOpened()) {
      return false;
    }
    const row = this.push.state(hostId);
    return row.supported && row.status !== "on";
  }

  /** Open the settings view at its own address; a repeat open keeps one entry. */
  open(): void {
    if (this.active) {
      return;
    }
    markOpened();
    if (!isSettingsUrl()) {
      globalThis.history.pushState({ canopySettings: true }, "", `${location.pathname}?${SETTINGS_QUERY}`);
    }
    // The watch starts first so the first paint reads this showing's flags.
    this.install.start();
    // The shell tears the previous route down first, so the flag goes up after.
    this.hooks.show();
    this.active = true;
  }

  /** The shell leaves for another route: the view stops listening for back,
   * and an address still naming settings drops it, so no route shows `?settings`. */
  leave(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.pushSection.leave();
    this.install.stop();
    if (isSettingsUrl()) {
      globalThis.history.replaceState(null, "", location.pathname);
    }
  }

  /** Close the view: back on the entry it pushed, else strip the address. */
  close(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.pushSection.leave();
    this.install.stop();
    if (globalThis.history.state?.canopySettings === true) {
      globalThis.history.back();
    } else {
      globalThis.history.replaceState(null, "", location.pathname);
    }
    this.hooks.closed();
  }

  /** Wire the gear in the header the shell just painted. */
  wireGear(): void {
    this.root.querySelector("#settings-open")?.addEventListener("click", () => this.open());
  }

  /** Paint the settings route: header, banner, the settings view, the footer. */
  mount(): void {
    this.root.innerHTML = `
    ${this.hooks.header()}
    <main class="settings-main">
      ${this.hooks.banner()}
      ${renderSettings(this.model())}
    </main>
    ${REMOTE_FOOTER}`;
    this.hooks.wireBanner();
    this.root.querySelector("#settings-back")?.addEventListener("click", () => this.close());
    this.root.querySelector("#settings-install")?.addEventListener("click", () => this.hooks.install());
    this.root.querySelector("#settings-swipe-tip")?.addEventListener("click", () => this.showSwipeTip());
    this.pushSection.wire();
    wireAiChats(this.root);
  }

  /** Re-arm the swipe tutorial for the next session open and say so. */
  private showSwipeTip(): void {
    resetOnboarding();
    const status = this.root.querySelector("#settings-swipe-tip-status");
    if (status) {
      status.textContent = "Shown the next time a session opens.";
    }
  }

  /** The settings model: the shell's state, nothing fetched. */
  private model(): SettingsModel {
    const hostId = this.hooks.hostId();
    const label = this.hooks.hostLabel();
    return {
      login: this.hooks.login(),
      hostName: label === "" ? hostId : label,
      presence: hostId === "" ? "offline" : hostPresence(hostId, this.hooks.online()),
      push: this.pushSection.model(),
      canInstall: this.hooks.canInstall(),
      installMode: this.install.mode(this.hooks.canInstall()),
      aiChats: hostId !== "" && hostHasMcp(hostId, this.hooks.online()),
    };
  }

  dispose(): void {
    this.install.stop();
    globalThis.removeEventListener("popstate", this.onPop);
  }
}
