// SPDX-License-Identifier: Apache-2.0
// Registers the install listeners as soon as the page script runs, before
// any await, so a `beforeinstallprompt` that fires while the identity
// request is still pending is kept rather than lost. The kept prompt lives
// in the shared store; InstallControl and the settings view read it there.

import { sharedInstallPromptStore } from "./install-banner.js";
import type { InstallPrompt } from "./push-view.js";

if (typeof globalThis.window !== "undefined") {
  globalThis.window.addEventListener("beforeinstallprompt", (event: Event) => {
    event.preventDefault();
    sharedInstallPromptStore.set(event as unknown as InstallPrompt);
  });
  globalThis.window.addEventListener("appinstalled", () => {
    sharedInstallPromptStore.clear();
  });
}
