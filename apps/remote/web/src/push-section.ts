// SPDX-License-Identifier: Apache-2.0
// The settings view's notification row: the connected host's push toggle
// and the install guidance on iPhone and iPad. Guests never reach this
// shell, so everyone here is an owner; the row still hides without the
// host's push feature.

import type { PushController } from "./push.js";
import { formatPushRegistrationError } from "./push-failure.js";
import { wirePushKinds } from "./push-kinds-view.js";
import { isInstalledApp, isIOSBrowser, wirePushRow } from "./push-view.js";
import type { PushRowModel } from "./push-view.js";

export interface PushSectionState {
  hostId: () => string;
  hostLabel: () => string;
}

export class PushSection {
  constructor(
    private readonly root: HTMLElement,
    private readonly push: PushController | null,
    private readonly state: PushSectionState,
  ) {}

  /** The row's model for the host, or null while the row must not show. */
  model(desktop = false): PushRowModel | null {
    if (this.push === null || this.state.hostId() === "") {
      return null;
    }
    const row = this.push.state(this.state.hostId());
    if (!row.supported) {
      return null;
    }
    const installed = isInstalledApp();
    const note = desktop && row.note !== null ? formatPushRegistrationError(row.note) : row.note;
    return {
      supported: true,
      status: row.status,
      note,
      iosNeedsInstall: isIOSBrowser() && !installed,
      hostLabel: this.state.hostLabel() === "" ? this.state.hostId() : this.state.hostLabel(),
      kinds: this.push.kindsFor(this.state.hostId()),
    };
  }

  /** The section is left: the next showing asks the host for the choices again. */
  leave(): void {
    this.push?.kinds.hide();
  }

  wire(): void {
    const push = this.push;
    if (push !== null) {
      wirePushKinds(this.root, {
        onSet: (kind, on) => push.kinds.set(kind, on),
        onRetry: () => push.kinds.retry(),
      });
    }
    wirePushRow(this.root, {
      onToggle: () => {
        if (this.push === null || this.state.hostId() === "") {
          return;
        }
        const row = this.push.state(this.state.hostId());
        if (row.status === "busy") {
          return;
        }
        void (row.status === "on" ? this.push.turnOff(this.state.hostId()) : this.push.turnOn(this.state.hostId()));
      },
    });
  }
}
