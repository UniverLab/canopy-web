// SPDX-License-Identifier: Apache-2.0
// The install row: a signed-in owner on the sessions home sees one Install
// app row while the browser keeps a deferred prompt (or the iOS steps sheet
// where it offers none), never when installed, on another route, or after
// two dismisses — and never gated on the host's push feature, so old hosts
// show it too.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import {
  getDismissCount,
  INSTALL_DISMISS_COUNT_KEY,
  INSTALL_DISMISS_LIMIT,
  InstallPromptStore,
  isInstallMuted,
  isPhoneBrowser,
  recordDismiss,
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

describe("dismiss counter", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("uses the documented storage key and limit", () => {
    expect(INSTALL_DISMISS_COUNT_KEY).toBe("canopy.install-dismiss-count");
    expect(INSTALL_DISMISS_LIMIT).toBe(2);
  });

  it("starts at zero and mutes after two taps", () => {
    expect(getDismissCount()).toBe(0);
    expect(isInstallMuted()).toBe(false);
    recordDismiss();
    expect(getDismissCount()).toBe(1);
    expect(isInstallMuted()).toBe(false);
    recordDismiss();
    expect(getDismissCount()).toBe(2);
    expect(localStorage.getItem(INSTALL_DISMISS_COUNT_KEY)).toBe("2");
    expect(isInstallMuted()).toBe(true);
  });

  it("treats garbage as zero", () => {
    localStorage.setItem(INSTALL_DISMISS_COUNT_KEY, "not-a-number");
    expect(getDismissCount()).toBe(0);
    expect(isInstallMuted()).toBe(false);
    localStorage.setItem(INSTALL_DISMISS_COUNT_KEY, "-3");
    expect(getDismissCount()).toBe(0);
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

  it("offers the install button on iOS, where it opens the steps sheet", () => {
    const html = renderInstallBanner({ installable: false, ios: true });
    expect(html).toContain('id="install-banner-install"');
    expect(html).toContain('id="install-banner-dismiss"');
  });

  it("wires install and dismiss", () => {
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
  });
});

describe("sessions home install row", () => {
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

  it("shows the row when installable, without the host's push feature", () => {
    shell.showSessions();
    expect(banner()).toBeNull();
    sharedInstallPromptStore.set({ prompt: async () => {} });
    shell.showSessions();
    expect(banner()).not.toBeNull();
    expect(root.querySelector("#install-banner-install")).not.toBeNull();
  });

  it("hides the row on the session route and while signed out", () => {
    sharedInstallPromptStore.set({ prompt: async () => {} });
    shell.showSessions();
    expect(banner()).not.toBeNull();
    shell.showSession("s1", "build");
    expect(banner()).toBeNull();
    shell.setLogin(null);
    shell.showSessions();
    expect(banner()).toBeNull();
  });

  it("hides the row once installed", () => {
    sharedInstallPromptStore.set({ prompt: async () => {} });
    stubMatchMedia((query) => query === "(display-mode: standalone)");
    shell.showSessions();
    expect(banner()).toBeNull();
  });

  it("runs the kept prompt on install tap and hides the row on accept", async () => {
    const prompt = vi.fn(async () => {});
    sharedInstallPromptStore.set({
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });
    shell.showSessions();
    root.querySelector<HTMLButtonElement>("#install-banner-install")?.click();
    expect(prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(banner()).toBeNull();
    });
  });

  it("hides the row when the browser dialog is dismissed", async () => {
    const prompt = vi.fn(async () => {});
    sharedInstallPromptStore.set({
      prompt,
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    });
    shell.showSessions();
    root.querySelector<HTMLButtonElement>("#install-banner-install")?.click();
    expect(prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(banner()).toBeNull();
    });
  });

  it("mutes the row after two dismiss taps", () => {
    sharedInstallPromptStore.set({ prompt: async () => {} });
    shell.showSessions();
    root.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    expect(getDismissCount()).toBe(1);
    shell.showSessions();
    expect(banner()).not.toBeNull();
    root.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    expect(isInstallMuted()).toBe(true);
    expect(banner()).toBeNull();
    shell.showSessions();
    expect(banner()).toBeNull();
  });

  it("opens the steps sheet on iOS and closes it", () => {
    stubUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148");
    shell.showSessions();
    expect(banner()).not.toBeNull();
    expect(root.querySelector("#install-banner-install")).not.toBeNull();
    root.querySelector<HTMLButtonElement>("#install-banner-install")?.click();
    const sheet = root.querySelector('[data-sheet="install"]');
    expect(sheet).not.toBeNull();
    expect(sheet?.textContent).toContain("Add to Home Screen");
    expect(sheet?.textContent).toContain("Share");
    root.querySelector<HTMLButtonElement>("#install-close")?.click();
    expect(root.querySelector('[data-sheet="install"]')).toBeNull();
  });
});

describe("account menu install entry", () => {
  let root: HTMLDivElement;
  let shell: ReturnType<typeof createShell> | null;

  const menuCalls = (): ShellCallbacks => ({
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

  const makeShell = (): void => {
    root = document.createElement("div");
    document.body.appendChild(root);
    const factory: TerminalFactory = () => {
      throw new Error("no terminal in this test");
    };
    shell = createShell(root, new SessionStore(), menuCalls(), {
      terminalFactory: factory,
      catalog: new CatalogStore(),
    });
    shell.setLogin("octo");
  };

  const openShell = (): void => {
    stubMatchMedia(() => false);
    makeShell();
  };

  const fireInstallPrompt = (): void => {
    window.dispatchEvent(new Event("beforeinstallprompt"));
  };

  const entry = (): HTMLElement | null => root.querySelector("#install-menu");

  beforeEach(() => {
    localStorage.clear();
    sharedInstallPromptStore.clear();
    shell = null;
  });

  afterEach(() => {
    shell?.dispose();
    shell = null;
    document.body.innerHTML = "";
    localStorage.clear();
    sharedInstallPromptStore.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the entry in the sessions header on the install event", () => {
    openShell();
    shell?.showSessions();
    expect(entry()).toBeNull();
    fireInstallPrompt();
    const menu = root.querySelector(".account-menu") as HTMLElement;
    const ids = [...menu.querySelectorAll("button")].map((button) => button.id);
    expect(ids[0]).toBe("install-menu");
    expect(ids).toContain("signout-menu");
  });

  it("patches the entry in place on header routes without sessions", () => {
    openShell();
    shell?.showHosts();
    expect(entry()).toBeNull();
    fireInstallPrompt();
    expect(entry()).not.toBeNull();
    expect(root.querySelector("main.hosts")).not.toBeNull();
    shell?.showPair();
    expect(entry()).not.toBeNull();
    expect(root.querySelector("main.pair")).not.toBeNull();
  });

  it("ignores the banner's dismiss counter", () => {
    openShell();
    fireInstallPrompt();
    shell?.showSessions();
    expect(root.querySelector(".install-banner")).not.toBeNull();
    expect(entry()).not.toBeNull();
    root.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    root.querySelector<HTMLButtonElement>("#install-banner-dismiss")?.click();
    expect(isInstallMuted()).toBe(true);
    expect(root.querySelector(".install-banner")).toBeNull();
    expect(entry()).not.toBeNull();
    shell?.showSessions();
    expect(entry()).not.toBeNull();
  });

  it("hides the entry once installed", () => {
    stubMatchMedia((query) => query === "(display-mode: standalone)");
    makeShell();
    fireInstallPrompt();
    shell?.showSessions();
    expect(root.querySelector(".install-banner")).toBeNull();
    expect(entry()).toBeNull();
  });

  it("hides the entry while signed out", () => {
    openShell();
    shell?.setLogin(null);
    fireInstallPrompt();
    shell?.showSessions();
    expect(entry()).toBeNull();
  });

  it("shows no entry over an open session", () => {
    openShell();
    fireInstallPrompt();
    shell?.showSessions();
    expect(entry()).not.toBeNull();
    shell?.showSession("s1", "build");
    expect(entry()).toBeNull();
    fireInstallPrompt();
    expect(entry()).toBeNull();
  });

  it("hides the entry where the browser offers no install", () => {
    openShell();
    shell?.showSessions();
    expect(entry()).toBeNull();
    expect(root.querySelector(".install-banner")).toBeNull();
  });

  it("runs the kept prompt from the menu and closes the account menu", async () => {
    openShell();
    const prompt = vi.fn(async () => {});
    sharedInstallPromptStore.set({
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });
    shell?.showSessions();
    expect(entry()).not.toBeNull();
    const details = root.querySelector("#account") as HTMLDetailsElement;
    details.open = true;
    root.querySelector<HTMLButtonElement>("#install-menu")?.click();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(details.open).toBe(false);
    await vi.waitFor(() => {
      expect(entry()).toBeNull();
    });
  });

  it("opens the steps sheet from the menu on iOS", () => {
    openShell();
    stubUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148");
    shell?.showSessions();
    expect(entry()).not.toBeNull();
    root.querySelector<HTMLButtonElement>("#install-menu")?.click();
    const sheet = root.querySelector('[data-sheet="install"]');
    expect(sheet).not.toBeNull();
    expect(sheet?.textContent).toContain("Add to Home Screen");
    expect(sheet?.textContent).toContain("Share");
    root.querySelector<HTMLButtonElement>("#install-close")?.click();
    expect(root.querySelector('[data-sheet="install"]')).toBeNull();
  });

  it("clears the entry on the installed event", () => {
    openShell();
    fireInstallPrompt();
    shell?.showSessions();
    expect(entry()).not.toBeNull();
    window.dispatchEvent(new Event("appinstalled"));
    expect(entry()).toBeNull();
    expect(root.querySelector(".install-banner")).toBeNull();
  });

  it("clears the entry when the display mode turns standalone", () => {
    const changes = new Set<(ev: { matches: boolean }) => void>();
    const query = {
      matches: false,
      media: "(display-mode: standalone)",
      addEventListener: (type: string, fn: (ev: { matches: boolean }) => void) => {
        if (type === "change") {
          changes.add(fn);
        }
      },
      removeEventListener: (type: string, fn: (ev: { matches: boolean }) => void) => {
        if (type === "change") {
          changes.delete(fn);
        }
      },
    };
    vi.stubGlobal("matchMedia", (asked: string) =>
      asked === "(display-mode: standalone)"
        ? query
        : { matches: false, media: asked, addEventListener: () => {}, removeEventListener: () => {} },
    );
    makeShell();
    fireInstallPrompt();
    shell?.showSessions();
    expect(entry()).not.toBeNull();
    query.matches = true;
    for (const fn of changes) {
      fn({ matches: true });
    }
    expect(entry()).toBeNull();
    expect(root.querySelector(".install-banner")).toBeNull();
  });

  it("dispose drops the install listeners", () => {
    openShell();
    shell?.dispose();
    shell = null;
    fireInstallPrompt();
    expect(sharedInstallPromptStore.installable).toBe(false);
  });
});
