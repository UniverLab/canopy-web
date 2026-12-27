// SPDX-License-Identifier: Apache-2.0
// The early install listeners: a beforeinstallprompt that fires before the
// shell mounts is kept in the shared store, InstallControl reads it when it
// is created, and a prompt that arrives later repaints the menu entry.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../src/install-early.js";
import { InstallPromptStore, sharedInstallPromptStore } from "../src/install-banner.js";
import { InstallControl } from "../src/install-control.js";
import type { InstallControlState } from "../src/install-control.js";

function fireWindow(type: string): void {
  window.dispatchEvent(new Event(type, { cancelable: true }));
}

function signedIn(login: string | null = "owner"): InstallControlState {
  return {
    login: () => login,
    route: () => "hosts",
    render: () => {},
    closeAccount: () => {},
  };
}

function accountRoot(): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = `<details id="account"><div class="account-menu"><button id="signout-menu">Sign out</button></div></details>`;
  document.body.append(root);
  return root;
}

describe("install-early listeners", () => {
  const controls: InstallControl[] = [];

  beforeEach(() => {
    sharedInstallPromptStore.clear();
  });

  afterEach(() => {
    for (const control of controls.splice(0)) {
      control.dispose();
    }
    document.body.innerHTML = "";
    sharedInstallPromptStore.clear();
  });

  it("keeps a prompt fired before mount so canInstall is true", () => {
    fireWindow("beforeinstallprompt");
    expect(sharedInstallPromptStore.installable).toBe(true);
    const control = new InstallControl(accountRoot(), signedIn());
    controls.push(control);
    expect(control.canInstall()).toBe(true);
  });

  it("shows the menu entry when a prompt is set after mount", () => {
    const root = accountRoot();
    const control = new InstallControl(root, signedIn());
    controls.push(control);
    expect(root.querySelector("#install-menu")).toBeNull();
    fireWindow("beforeinstallprompt");
    expect(root.querySelector("#install-menu")).not.toBeNull();
  });

  it("hides the menu entry when the app installs after mount", () => {
    const root = accountRoot();
    const control = new InstallControl(root, signedIn());
    controls.push(control);
    fireWindow("beforeinstallprompt");
    expect(root.querySelector("#install-menu")).not.toBeNull();
    fireWindow("appinstalled");
    expect(sharedInstallPromptStore.installable).toBe(false);
    expect(root.querySelector("#install-menu")).toBeNull();
  });

  it("leaves the store empty when appinstalled fires before mount", () => {
    fireWindow("beforeinstallprompt");
    fireWindow("appinstalled");
    expect(sharedInstallPromptStore.installable).toBe(false);
  });

  it("keeps canInstall false for a guest even with a prompt kept", () => {
    fireWindow("beforeinstallprompt");
    expect(sharedInstallPromptStore.installable).toBe(true);
    const control = new InstallControl(accountRoot(), signedIn(null));
    controls.push(control);
    expect(control.canInstall()).toBe(false);
  });

  it("notifies subscribers on take and clear as well as set", () => {
    const store = new InstallPromptStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    const prompt = { prompt: async () => {} };
    store.set(prompt);
    expect(calls).toBe(1);
    store.take();
    expect(calls).toBe(2);
    store.clear();
    expect(calls).toBe(3);
  });

  it("subscribe returns a function that stops the calls", () => {
    const store = new InstallPromptStore();
    let calls = 0;
    const stop = store.subscribe(() => {
      calls += 1;
    });
    const prompt = { prompt: async () => {} };
    store.set(prompt);
    expect(calls).toBe(1);
    stop();
    store.set(prompt);
    store.take();
    store.clear();
    expect(calls).toBe(1);
  });
});
