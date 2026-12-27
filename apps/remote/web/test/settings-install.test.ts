// SPDX-License-Identifier: Apache-2.0
// The settings install section on a phone browser that offers no install
// prompt: the steps after 5 s, the button when a prompt is held or arrives
// (at any moment while Settings is shown), the installed line for an installed
// app or an `appinstalled` event, a fresh timer per showing, and nothing new
// on a desktop. A fake clock drives the 5 s timer; matchMedia is stubbed.
import "../src/install-early.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import { sharedInstallPromptStore } from "../src/install-banner.js";
import { PushController } from "../src/push.js";
import { SessionStore } from "../src/sessions.js";

const STEPS =
  "Open this page in your full browser from its menu, then tap Install app or Add to Home screen.";
const INSTALLED = "Canopy is installed. Open it from its icon on your home screen.";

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

/** The media queries the page answers; anything not listed does not match. */
interface MediaAnswers {
  coarse: boolean;
  narrow: boolean;
  standalone: boolean;
}

const original = globalThis.matchMedia;

function stubMatchMedia(answers: MediaAnswers): void {
  const table: Record<string, boolean> = {
    "(pointer: coarse)": answers.coarse,
    "(max-width: 600px)": answers.narrow,
    "(display-mode: standalone)": answers.standalone,
  };
  globalThis.matchMedia = ((query: string) => ({
    matches: table[query] ?? false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof globalThis.matchMedia;
}

const PHONE: MediaAnswers = { coarse: true, narrow: true, standalone: false };
const DESKTOP: MediaAnswers = { coarse: false, narrow: false, standalone: false };
const INSTALLED_PHONE: MediaAnswers = { coarse: true, narrow: true, standalone: true };

describe("the settings install section", () => {
  let root: HTMLDivElement;
  let shell: Shell;

  const boot = (answers: MediaAnswers): void => {
    stubMatchMedia(answers);
    const sessions = new SessionStore();
    sessions.replace([]);
    shell = createShell(root, sessions, noopCalls(), {
      catalog: new CatalogStore(),
      push: ownerPush(),
    });
    shell.setLogin("octo");
    shell.setHostLabel("demo host");
    shell.setHostId("h1");
    shell.setConnectionState("connected");
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host" }]);
    shell.showSessions();
  };

  const openSettings = (): void => {
    root.querySelector<HTMLButtonElement>("#settings-open")?.click();
  };

  /** The section's text paragraph: the one without the install button. */
  const installText = (): string | null => {
    const paragraphs = [...root.querySelectorAll<HTMLParagraphElement>(".settings-install p")];
    const text = paragraphs.find((p) => p.querySelector("button") === null);
    return text?.textContent ?? null;
  };

  const hasButton = (): boolean => root.querySelector("#settings-install") !== null;

  const advance = (ms: number): void => {
    vi.advanceTimersByTime(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    localStorage.clear();
    history.replaceState(null, "", "/");
    sharedInstallPromptStore.take();
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    shell.dispose();
    sharedInstallPromptStore.take();
    vi.useRealTimers();
    globalThis.matchMedia = original;
    root.remove();
    document.body.innerHTML = "";
    history.replaceState(null, "", "/");
  });

  it("shows no steps before 5 s on a phone with no prompt, then the steps at 5 s", () => {
    boot(PHONE);
    openSettings();
    advance(4_900);
    expect(installText()).toBeNull();
    expect(hasButton()).toBe(false);
    advance(100);
    expect(installText()).toBe(STEPS);
    expect(hasButton()).toBe(false);
  });

  it("shows the button at once when a prompt is held on a phone", () => {
    boot(PHONE);
    offerInstall();
    openSettings();
    expect(hasButton()).toBe(true);
    advance(10_000);
    expect(installText()).toBeNull();
    expect(hasButton()).toBe(true);
  });

  it("shows the button and never the steps when the prompt arrives at 2 s", () => {
    boot(PHONE);
    openSettings();
    advance(2_000);
    offerInstall();
    expect(hasButton()).toBe(true);
    advance(10_000);
    expect(installText()).toBeNull();
    expect(hasButton()).toBe(true);
  });

  it("replaces the steps with the button when the prompt arrives at 8 s", () => {
    boot(PHONE);
    openSettings();
    advance(8_000);
    expect(installText()).toBe(STEPS);
    offerInstall();
    expect(installText()).toBeNull();
    expect(hasButton()).toBe(true);
    advance(10_000);
    expect(hasButton()).toBe(true);
    expect(installText()).toBeNull();
  });

  it("shows the installed line at once for an installed app, with no button", () => {
    boot(INSTALLED_PHONE);
    openSettings();
    expect(installText()).toBe(INSTALLED);
    expect(hasButton()).toBe(false);
    advance(10_000);
    expect(installText()).toBe(INSTALLED);
    expect(hasButton()).toBe(false);
  });

  it("switches to the installed line when appinstalled fires while settings is shown", () => {
    boot(PHONE);
    openSettings();
    advance(1_000);
    globalThis.dispatchEvent(new Event("appinstalled"));
    expect(installText()).toBe(INSTALLED);
    expect(hasButton()).toBe(false);
    advance(10_000);
    expect(installText()).toBe(INSTALLED);
  });

  it("drops the held prompt when appinstalled fires while settings is shown", () => {
    boot(PHONE);
    offerInstall();
    openSettings();
    expect(hasButton()).toBe(true);
    globalThis.dispatchEvent(new Event("appinstalled"));
    expect(sharedInstallPromptStore.installable).toBe(false);
    expect(installText()).toBe(INSTALLED);
    expect(hasButton()).toBe(false);
  });

  it("starts a new 5 s timer when settings is shown again, with no earlier timer left", () => {
    boot(PHONE);
    openSettings();
    advance(1_000);
    shell.showSessions();
    openSettings();
    advance(4_500);
    expect(installText()).toBeNull();
    advance(500);
    expect(installText()).toBe(STEPS);
  });

  it("shows nothing new on a desktop browser", () => {
    boot(DESKTOP);
    openSettings();
    advance(10_000);
    expect(root.querySelector(".settings-install")).toBeNull();
    expect(hasButton()).toBe(false);
  });
});
