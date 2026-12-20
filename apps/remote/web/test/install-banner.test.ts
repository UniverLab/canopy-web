// SPDX-License-Identifier: Apache-2.0
// The install banner: visible to a signed-in owner on the sessions home
// while installation is on offer (or the iOS steps apply), never when
// installed, on another route, or after a dismiss — and never gated on
// the host's push feature, so old hosts show it too.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import {
  dismissBanner,
  INSTALL_DISMISSED_KEY,
  InstallPromptStore,
  isBannerDismissed,
  isPhoneBrowser,
  renderInstallBanner,
  sharedInstallPromptStore,
  wireInstallBanner,
} from "../src/install-banner.js";
import { SessionStore } from "../src/sessions.js";
import type { TerminalFactory } from "../src/terminal.js";

function stubMatchMedia(matches: (query: string) => boolean): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string) => ({
      matches: matches(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  );
}

function stubUserAgent(agent: string): void {
  vi.spyOn(globalThis.navigator, "userAgent", "get").mockReturnValue(agent);
}

describe("InstallPromptStore", () => {
  it("starts unusable, keeps the fired event, and hands it out once", () => {
    const store = new InstallPromptStore();
    expect(store.installable).toBe(false);
    expect(store.take()).toBeNull();
    const prompt = { prompt: async () => {} };
    store.set(prompt);
    expect(store.installable).toBe(true);
    expect(store.take()).toBe(prompt);
    expect(store.installable).toBe(false);
    expect(store.take()).toBeNull();
  });

  it("forgets the event on clear", () => {
    const store = new InstallPromptStore();
    store.set({ prompt: async () => {} });
    store.clear();
    expect(store.installable).toBe(false);
  });
});

describe("isPhoneBrowser", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sees a coarse pointer", () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    expect(isPhoneBrowser()).toBe(true);
  });

  it("sees a mobile user agent without a coarse pointer", () => {
    stubMatchMedia(() => false);
    stubUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36");
    expect(isPhoneBrowser()).toBe(true);
  });

  it("misses a desktop browser", () => {
    stubMatchMedia(() => false);
    stubUserAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36");
    expect(isPhoneBrowser()).toBe(false);
  });
});

describe("banner dismissal", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("starts un-dismissed and remembers the tap", () => {
    expect(isBannerDismissed()).toBe(false);
    dismissBanner();
    expect(isBannerDismissed()).toBe(true);
    expect(localStorage.getItem(INSTALL_DISMISSED_KEY)).toBe("1");
  });
});

describe("renderInstallBanner", () => {
  it("stays empty with nothing to say", () => {
    expect(renderInstallBanner({ installable: false, ios: false })).toBe("");
  });

  it("offers the install button where the browser offered one", () => {
    const html = renderInstallBanner({ installable: true, ios: false });
    expect(html).toContain('id="install-banner-install"');
    expect(html).toContain('id="install-banner-dismiss"');
  });

  it("gives the home-screen steps with no button on iOS", () => {
    const html = renderInstallBanner({ installable: false, ios: true });
    expect(html).toContain("Add to Home Screen");
    expect(html).not.toContain('id="install-banner-install"');
    expect(html).toContain('id="install-banner-dismiss"');
  });

  it("wires install and dismiss, and tolerates the missing iOS button", () => {
    const root = document.createElement("div");
    root.innerHTML = renderInstallBanner({ installable: true, ios: false });
    let installed = 0;
    let dismissed = 0;
    wireInstallBanner(root, {
      onInstall: () => {
        installed += 1;
      },
      onDismiss: () => {
        dismissed += 1;
      },
    });
    root.querySelector<HTMLButtonElement>("#install-banner-install")?.click();
    root.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    expect(installed).toBe(1);
    expect(dismissed).toBe(1);

    const ios = document.createElement("div");
    ios.innerHTML = renderInstallBanner({ installable: false, ios: true });
    expect(() =>
      wireInstallBanner(ios, {
        onInstall: () => {
          installed += 1;
        },
        onDismiss: () => {
          dismissed += 1;
        },
      }),
    ).not.toThrow();
    ios.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    expect(dismissed).toBe(2);
  });
});

describe("sessions home install banner", () => {
  let root: HTMLDivElement;
  let shell: ReturnType<typeof createShell>;

  const calls = (): ShellCallbacks => ({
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
  });

  beforeEach(() => {
    localStorage.clear();
    sharedInstallPromptStore.clear();
    stubMatchMedia(() => false);
    root = document.createElement("div");
    document.body.appendChild(root);
    const factory: TerminalFactory = () => {
      throw new Error("no terminal in this test");
    };
    shell = createShell(root, new SessionStore(), calls(), {
      terminalFactory: factory,
      catalog: new CatalogStore(),
    });
    shell.setLogin("octo");
  });

  afterEach(() => {
    shell.dispose();
    root.remove();
    document.body.innerHTML = "";
    localStorage.clear();
    sharedInstallPromptStore.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const banner = (): HTMLElement | null => root.querySelector(".install-banner");

  it("shows the banner when installable, without the host's push feature", () => {
    shell.showSessions();
    expect(banner()).toBeNull();
    sharedInstallPromptStore.set({ prompt: async () => {} });
    shell.showSessions();
    expect(banner()).not.toBeNull();
    expect(root.querySelector("#install-banner-install")).not.toBeNull();
  });

  it("hides the banner on the session route and while signed out", () => {
    sharedInstallPromptStore.set({ prompt: async () => {} });
    shell.showSessions();
    expect(banner()).not.toBeNull();
    shell.showSession("s1", "build");
    expect(banner()).toBeNull();
    shell.setLogin(null);
    shell.showSessions();
    expect(banner()).toBeNull();
  });

  it("hides the banner once installed", () => {
    sharedInstallPromptStore.set({ prompt: async () => {} });
    stubMatchMedia((query) => query === "(display-mode: standalone)");
    shell.showSessions();
    expect(banner()).toBeNull();
  });

  it("shows the iOS steps with no install button", () => {
    stubUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148");
    shell.showSessions();
    const found = banner();
    expect(found).not.toBeNull();
    expect(found?.textContent).toContain("Add to Home Screen");
    expect(root.querySelector("#install-banner-install")).toBeNull();
    expect(root.querySelector("#install-banner-dismiss")).not.toBeNull();
  });

  it("opens the browser dialog once on install tap", () => {
    const prompt = vi.fn(async () => {});
    sharedInstallPromptStore.set({ prompt });
    shell.showSessions();
    root.querySelector<HTMLButtonElement>("#install-banner-install")?.click();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(banner()).toBeNull();
  });

  it("remembers the dismiss tap and stays hidden on rerender", () => {
    sharedInstallPromptStore.set({ prompt: async () => {} });
    shell.showSessions();
    root.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    expect(localStorage.getItem(INSTALL_DISMISSED_KEY)).toBe("1");
    expect(banner()).toBeNull();
    shell.showSessions();
    expect(banner()).toBeNull();
  });
});
