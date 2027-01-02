// SPDX-License-Identifier: Apache-2.0
// The settings view: the gear in the signed-in header, its own address
// (?settings) that the back button closes, the home without the notification
// row, the install banner or the computer card, and the gear's mark that
// stays until settings was opened once. No relay: the shell is driven by its
// own setters and the push controller is a plain fake.
import "../src/install-early.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILD_ID, shortBuildId } from "../src/app-update.js";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import { PushController } from "../src/push.js";
import { SessionStore } from "../src/sessions.js";
import { SETTINGS_OPENED_KEY } from "../src/settings-route.js";
import { ONBOARD_KEY } from "../src/swipe-pane.js";
import { sharedInstallPromptStore } from "../src/install-banner.js";

function noopCalls(): ShellCallbacks {
  return {
    onPair: () => {},
    onConnect: () => {},
    onDisconnect: () => {},
    onRetry: () => {},
    onPairAgain: () => {},
    onOpenSession: () => {},
    onLeaveSession: () => {},
    onSignOut: () => {},
    onForgetDevice: () => {},
    onKeyPress: () => {},
    onTerminalInput: () => {},
    onControlSize: () => {},
    onReleaseSize: () => {},
    onKill: () => true,
    onSpawn: () => true,
    onCompose: () => true,
    onSendDraft: () => true,
    onSendTyped: () => true,
    onSchedule: () => true,
    onScheduledList: () => true,
    onScheduledCancel: () => true,
    onGraphsRequest: () => {},
    onWatchGraph: () => {},
    onUnwatchGraph: () => {},
    onGraphControl: () => true,
  };
}

/** A push controller that offers notifications for the owner's host. */
function ownerPush(): PushController {
  const ctrl = new PushController({ send: () => true, onChange: () => {} });
  ctrl.handleHello(["push"], true);
  return ctrl;
}

/** Fire the browser's install offer, as a non-installed page receives it. */
function offerInstall(): void {
  const event = new Event("beforeinstallprompt") as Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: "dismissed" }>;
  };
  event.prompt = async () => {};
  event.userChoice = Promise.resolve({ outcome: "dismissed" });
  globalThis.dispatchEvent(event);
}

describe("the settings view", () => {
  let root: HTMLDivElement;
  let shell: Shell;

  const boot = (push: PushController | null = ownerPush()): void => {
    // The first (empty) list has arrived, so the tabs stand, not the connecting stage.
    const sessions = new SessionStore();
    sessions.replace([]);
    shell = createShell(root, sessions, noopCalls(), { catalog: new CatalogStore(), push });
    shell.setLogin("octo");
    shell.setHostLabel("demo host");
    shell.setHostId("h1");
    shell.setConnectionState("connected");
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host" }]);
    shell.showSessions();
  };

  beforeEach(() => {
    // Phone layout: these homes keep #session-list. happy-dom matches the
    // desktop query by default, while the computer Overview shows sessions
    // in the side column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    localStorage.clear();
    history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    shell.dispose();
    sharedInstallPromptStore.take();
    root.remove();
    document.body.innerHTML = "";
    history.replaceState(null, "", "/");
  });

  it("puts a gear in the signed-in header, marked until settings is opened", () => {
    boot();
    expect(root.querySelector(".topbar #settings-open")?.getAttribute("aria-label")).toBe(
      "Settings",
    );
    expect(root.querySelector("#settings-open .gear-mark")).not.toBeNull();
  });

  it("leaves the home without the notification row, the install banner or the computer card", () => {
    boot();
    expect(root.querySelector(".push-row")).toBeNull();
    expect(root.querySelector("#push-toggle")).toBeNull();
    expect(root.querySelector("#host-status")).toBeNull();
    expect(root.querySelector(".install-banner")).toBeNull();
    expect(root.querySelector("#session-list")).not.toBeNull();
  });

  it("opens at its own address, shows the computer, the sign-in and the version", () => {
    boot();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    expect(location.search).toBe("?settings");
    expect(document.body.dataset.view).toBe("settings");
    const view = root.querySelector("#settings-view");
    expect(view).not.toBeNull();
    expect(view?.querySelector(".push-row")).not.toBeNull();
    expect(view?.querySelector(".settings-name")?.textContent).toBe("demo host");
    expect(view?.querySelector(".settings-state")?.textContent).toBe("online");
    expect(view?.querySelector(".settings-signin")?.textContent).toBe(
      "Signed in · sign-in lasts 30 days",
    );
    expect(view?.querySelector(".settings-version")?.textContent).toContain("Remote app v");
    expect(view?.querySelector(".settings-version")?.textContent).toContain(shortBuildId(BUILD_ID));
    expect(root.querySelector("#session-list")).toBeNull();
  });

  it("offers install in settings only while the app can be installed", () => {
    boot();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    expect(root.querySelector("#settings-install")).toBeNull();
    shell.showSessions();
    offerInstall();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    expect(root.querySelector("#settings-install")).not.toBeNull();
  });

  it("keeps the notice for an expired sign-in on the home, with its copy button", () => {
    boot();
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host", state: "needs_login" }]);
    const copy = root.querySelector("#host-expired [data-copy]");
    expect(copy?.getAttribute("data-copy")).toBe("canopy remote login");
  });

  it("clears the gear's mark once settings was opened", async () => {
    boot();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    expect(localStorage.getItem(SETTINGS_OPENED_KEY)).not.toBeNull();
    root.querySelector<HTMLButtonElement>("#settings-back")?.click();
    // The close walks the history back; let that traversal land in this test.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(root.querySelector("#settings-open .gear-mark")).toBeNull();
  });

  it("hides the gear's mark when notifications cannot be offered", () => {
    boot(null);
    expect(root.querySelector("#settings-open .gear-mark")).toBeNull();
  });

  it("re-arms the swipe tip for the next session open", () => {
    boot();
    localStorage.setItem(ONBOARD_KEY, "1");
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    expect(root.querySelector("#settings-swipe-tip")).not.toBeNull();
    root.querySelector<HTMLButtonElement>("#settings-swipe-tip")?.click();
    expect(localStorage.getItem(ONBOARD_KEY)).toBeNull();
    expect(root.querySelector("#settings-swipe-tip-status")?.textContent).toBe(
      "Shown the next time a session opens.",
    );
  });

  it("closes on the back button, returning to the sessions home", async () => {
    boot();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    const popped = new Promise<void>((resolve) => {
      globalThis.addEventListener("popstate", () => resolve(), { once: true });
    });
    history.back();
    await popped;
    expect(root.querySelector("#settings-view")).toBeNull();
    expect(root.querySelector("#session-list")).not.toBeNull();
    expect(location.search).toBe("");
  });

  it("drops its address when another route takes over, and a repeat gear tap keeps it", () => {
    boot();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
    expect(root.querySelector("#settings-view")).not.toBeNull();
    expect(location.search).toBe("?settings");
    shell.showSessions();
    expect(location.search).toBe("");
    expect(root.querySelector("#session-list")).not.toBeNull();
  });
});
