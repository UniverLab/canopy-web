// SPDX-License-Identifier: Apache-2.0
// The install section's state while Settings is on screen. A phone browser
// that offers no install prompt (an embedded tab in another app, say) gets
// the steps for its own menu after a short wait, since the prompt may still
// arrive; a held or late prompt replaces the steps with the button; a
// person who already installed the app is told to open it from its icon.
// The watch subscribes to the kept prompt and to `appinstalled` for one
// showing only: the settings route starts it on open and stops it on leave.

import type { InstallPromptStore } from "./install-banner.js";
import { isInstalledApp, isIOSBrowser } from "./push-view.js";
import type { InstallMode } from "./settings-view.js";

/** How long a phone browser without a prompt waits before the steps show. */
export const INSTALL_STEPS_DELAY_MS = 5_000;

/** True on a phone browser: a coarse pointer and a narrow viewport, not an iPhone or iPad. */
export function isPhoneLayout(): boolean {
  try {
    if (typeof globalThis.matchMedia !== "function") {
      return false;
    }
    return (
      globalThis.matchMedia("(pointer: coarse)").matches &&
      globalThis.matchMedia("(max-width: 600px)").matches &&
      !isIOSBrowser()
    );
  } catch {
    return false;
  }
}

/** The install section's state for one showing of Settings. */
export class InstallWatch {
  private installedSeen = false;
  private stepsDue = false;
  private phone = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;

  private readonly onPrompt = (): void => {
    this.clearTimer();
    this.stepsDue = false;
    this.onChange();
  };

  private readonly onInstalled = (): void => {
    this.installedSeen = true;
    this.clearTimer();
    // As the account menu does: the installed app holds no prompt any more.
    this.prompts.clear();
    this.onChange();
  };

  constructor(
    private readonly prompts: InstallPromptStore,
    private readonly onChange: () => void,
  ) {}

  /** Begin one showing: fresh flags, the listeners, and the steps timer when due. */
  start(): void {
    this.stop();
    this.installedSeen = false;
    this.stepsDue = false;
    this.phone = isPhoneLayout();
    this.unsubscribe = this.prompts.subscribe(this.onPrompt);
    globalThis.addEventListener("appinstalled", this.onInstalled);
    if (this.phone && !isInstalledApp() && !this.prompts.installable) {
      this.timer = setTimeout(() => this.showSteps(), INSTALL_STEPS_DELAY_MS);
    }
  }

  /** End the showing: no timer, no listeners. */
  stop(): void {
    this.clearTimer();
    this.unsubscribe?.();
    this.unsubscribe = null;
    globalThis.removeEventListener("appinstalled", this.onInstalled);
  }

  /** The section's mode now; `canInstall` is the desktop and iPhone answer. */
  mode(canInstall: boolean): InstallMode {
    if (!this.phone) {
      return canInstall ? "button" : "none";
    }
    if (this.installedSeen || isInstalledApp()) {
      return "installed";
    }
    if (this.prompts.installable) {
      return "button";
    }
    return this.stepsDue ? "steps" : "none";
  }

  private showSteps(): void {
    this.timer = null;
    this.stepsDue = true;
    this.onChange();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
