// SPDX-License-Identifier: Apache-2.0
// The sessions home's notification row: the connected host's push toggle
// and the install guidance. Guests never reach this shell, so everyone
// here is an owner; the row still hides without the host's push feature.

import { sharedInstallPromptStore } from "./install-banner.js";
import type { InstallPromptStore } from "./install-banner.js";
import type { PushController } from "./push.js";
import { isInstalledApp, isIOSBrowser, renderPushRow, wirePushRow } from "./push-view.js";
import type { InstallPrompt } from "./push-view.js";

export interface PushSectionState {
  hostId: () => string;
  hostLabel: () => string;
  homeTab: () => string;
  route: () => string;
  render: () => void;
}

export class PushSection {
  constructor(
    private readonly root: HTMLElement,
    private readonly push: PushController | null,
    private readonly state: PushSectionState,
    private readonly prompts: InstallPromptStore = sharedInstallPromptStore,
  ) {
    if (typeof globalThis.window !== "undefined") {
      globalThis.window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        this.prompts.set(event as unknown as InstallPrompt);
        if (this.state.route() === "sessions") {
          this.state.render();
        }
      });
      globalThis.window.addEventListener("appinstalled", () => {
        this.prompts.clear();
        if (this.state.route() === "sessions") {
          this.state.render();
        }
      });
    }
  }

  html(): string {
    if (this.push === null || this.state.hostId() === "" || this.state.homeTab() !== "sessions") {
      return "";
    }
    const row = this.push.state(this.state.hostId());
    if (!row.supported) {
      return "";
    }
    const installed = isInstalledApp();
    return renderPushRow({
      supported: true,
      status: row.status,
      note: row.note,
      iosNeedsInstall: isIOSBrowser() && !installed,
      installable: this.prompts.installable,
      installed,
      hostLabel: this.state.hostLabel() === "" ? this.state.hostId() : this.state.hostLabel(),
    });
  }

  wire(): void {
    wirePushRow(this.root, {
      onToggle: () => {
        if (this.push === null || this.state.hostId() === "") {
          return;
        }
        const row = this.push.state(this.state.hostId());
        void (row.status === "on" ? this.push.turnOff(this.state.hostId()) : this.push.turnOn(this.state.hostId()));
      },
      onInstall: () => {
        const kept = this.prompts.take();
        if (kept) {
          void kept.prompt();
        }
        if (this.state.route() === "sessions") {
          this.state.render();
        }
      },
    });
  }
}
