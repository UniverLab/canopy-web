// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import { connectFailMessage } from "../src/peer.js";
import type { PromptDraft, SpawnRequest } from "../src/protocol.js";
import { openSessionName, SessionStore } from "../src/sessions.js";
import { SessionController } from "../src/session.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";
import { KEYBAR_KEY } from "../src/terminal-prefs.js";
import { sessionTitle } from "../src/titles.js";
import type { PairSubmit } from "../src/ui.js";

class FakeHandle implements TerminalHandle {
  written: Uint8Array[] = [];
  clears = 0;
  disposed = false;
  focuses = 0;
  atBottom = true;
  alternate = false;
  cols: number;
  rows: number;
  resizes: { cols: number; rows: number }[] = [];
  private inputListeners: ((text: string) => void)[] = [];
  private scrollListeners: (() => void)[] = [];
  private bufferListeners: (() => void)[] = [];

  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
  }

  resize = (cols: number, rows: number): void => {
    this.cols = cols;
    this.rows = rows;
    this.resizes.push({ cols, rows });
  };

  write = (data: Uint8Array): void => {
    this.written.push(data);
  };
  clear = (): void => {
    this.clears += 1;
  };
  focus = (): void => {
    this.focuses += 1;
  };
  blur = (): void => {};
  scrollToBottom = (): void => {
    this.atBottom = true;
  };
  isAtBottom = (): boolean => this.atBottom;
  isAlternateBuffer = (): boolean => this.alternate;
  onBufferChange = (callback: () => void): (() => void) => {
    this.bufferListeners.push(callback);
    return () => {};
  };
  onUserInput = (callback: (text: string) => void): (() => void) => {
    this.inputListeners.push(callback);
    return () => {};
  };
  onScroll = (callback: () => void): (() => void) => {
    this.scrollListeners.push(callback);
    return () => {};
  };
  onReady = (callback: () => void): (() => void) => {
    callback();
    return () => {};
  };
  getSelection = (): string => "";
  onSelectionChange = (): (() => void) => () => {};
  bufferText = (): string => "";
  dispose = (): void => {
    this.disposed = true;
  };

  emitInput(text: string): void {
    for (const listener of this.inputListeners) {
      listener(text);
    }
  }

  emitScroll(atBottom: boolean): void {
    this.atBottom = atBottom;
    for (const listener of this.scrollListeners) {
      listener();
    }
  }

  emitBufferChange(alternate: boolean): void {
    this.alternate = alternate;
    for (const listener of this.bufferListeners) {
      listener();
    }
  }
}

describe("createShell", () => {
  let root: HTMLDivElement;
  let store: SessionStore;
  let catalog: CatalogStore;
  let shell: Shell;
  let calls: ShellCallbacks & {
    pairs: PairSubmit[];
    keys: Uint8Array[];
    inputs: Uint8Array[];
    controlSizes: { cols: number; rows: number }[];
    spawns: { spawn: SpawnRequest; req: string }[];
    composes: { draft: PromptDraft; req: string }[];
    draftSends: { draft: PromptDraft; req: string }[];
  };
  let handles: FakeHandle[];
  let sendable: boolean;
  let released: number;

  const query = <T extends Element>(selector: string): T => {
    const el = root.querySelector(selector);
    if (!el) {
      throw new Error(`missing ${selector}`);
    }
    return el as T;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-27T00:00:00.000Z"));
    // Phone refit path with a wide panel: happy-dom defaults to a wide
    // window that matches the computer query, but these shell size tests
    // cover the phone refit (the computer layout is covered by
    // terminal-desktop-fit.test.ts). A fine pointer without the desktop
    // width keeps the phone refit while the wide-panel width rules still
    // read the fitted cols, never the phone default.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: fine)" }));
    localStorage.clear();
    root = document.createElement("div");
    document.body.appendChild(root);
    store = new SessionStore();
    // The first (empty) list has arrived, so the tabs stand, not the connecting stage.
    store.replace([]);
    catalog = new CatalogStore();
    catalog.replace({
      clis: [
        { cli: "muse", label: "Muse", models: ["spark"] },
        { cli: "claude", label: "Claude", models: [] },
      ],
      projects: [
        { name: "demo", path: "/home/u/demo" },
        { name: "other", path: "/home/u/other" },
      ],
      presets: [{ name: "review", preview: "Review the diff." }],
      skills: [{ name: "tdd", label: "TDD" }],
    });
    handles = [];
    sendable = true;
    const factory: TerminalFactory = (_host, cols, rows) => {
      const handle = new FakeHandle(cols, rows);
      handles.push(handle);
      return handle;
    };
    const pairs: PairSubmit[] = [];
    const keys: Uint8Array[] = [];
    const inputs: Uint8Array[] = [];
    const controlSizes: { cols: number; rows: number }[] = [];
    released = 0;
    const spawns: { spawn: SpawnRequest; req: string }[] = [];
    const composes: { draft: PromptDraft; req: string }[] = [];
    const draftSends: { draft: PromptDraft; req: string }[] = [];
    const signal = {
      connected: [] as string[],
      disconnects: 0,
      retries: 0,
      pairAgains: 0,
      opened: [] as string[],
      left: 0,
    };
    calls = {
      pairs,
      keys,
      inputs,
      controlSizes,
      spawns,
      composes,
      draftSends,
      onPair: (submit) => pairs.push(submit),
      onConnect: (hostId) => signal.connected.push(hostId),
      onDisconnect: () => {
        signal.disconnects += 1;
      },
      onRetry: () => {
        signal.retries += 1;
      },
      onPairAgain: () => {
        signal.pairAgains += 1;
      },
      onOpenSession: (id) => signal.opened.push(id),
      onLeaveSession: () => {
        signal.left += 1;
      },
      onSignOut: () => {},
      onForgetDevice: () => {},
      onKeyPress: (bytes) => keys.push(bytes),
      onTerminalInput: (bytes) => inputs.push(bytes),
      onControlSize: (cols, rows) => controlSizes.push({ cols, rows }),
      onReleaseSize: () => {
        released += 1;
      },
      onKill: () => true,
      onSpawn: (spawn, req) => {
        spawns.push({ spawn, req });
        return sendable;
      },
      onCompose: (draft, req) => {
        composes.push({ draft, req });
        return sendable;
      },
      onSendDraft: (draft, req) => {
        draftSends.push({ draft, req });
        return sendable;
      },
      onSendTyped: () => sendable,
      onSchedule: () => sendable,
      onScheduledList: () => sendable,
      onScheduledCancel: () => sendable,
      onGraphsRequest: () => {},
      onWatchGraph: () => {},
      onUnwatchGraph: () => {},
      onGraphControl: () => true,
    };
    (
      calls as unknown as {
        signal: typeof signal;
      }
    ).signal = signal;
    shell = createShell(root, store, calls, { terminalFactory: factory, catalog });
  });

  afterEach(() => {
    shell.dispose();
    root.remove();
    document.body.innerHTML = "";
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const signal = () =>
    (
      calls as unknown as {
        signal: {
          connected: string[];
          disconnects: number;
          retries: number;
          pairAgains: number;
          opened: string[];
          left: number;
        };
      }
    ).signal;

  it("shows the sign-in button", () => {
    shell.showSignIn();
    const button = query<HTMLButtonElement>("#signin-go");
    expect(button.textContent).toBe("Sign in with GitHub");
    expect(button.classList.contains("signin-github")).toBe(true);
    expect(button.classList.contains("primary")).toBe(false);
  });

  it("wears the header banner home link on every route but the session, never a body banner", () => {
    const routes: Array<() => void> = [
      () => shell.showSignIn(),
      () => shell.showPair(),
      () => shell.showHosts(),
      () => shell.showSessions(),
    ];
    for (const show of routes) {
      show();
      const home = root.querySelector("#brand-home");
      expect(home?.getAttribute("aria-label")).toBe("Canopy remote, home");
      expect(home?.querySelectorAll(".look-banner-line")).toHaveLength(10);
      expect(home?.querySelector(".look-banner-header")?.getAttribute("aria-hidden")).toBe("true");
      expect(home?.querySelector(".look-banner-vh")?.textContent).toBe("Canopy Remote");
      expect(home?.querySelector(".brand-remote-tag")).toBeNull();
      expect(home?.querySelector(".look-banner-remote")).not.toBeNull();
      expect(root.querySelector(".look-banner")).toBeNull();
    }
    // The session view is full screen: no header, so no banner home there.
    shell.showSession("s1", "build");
    expect(root.querySelector(".topbar")).toBeNull();
    expect(root.querySelector("#brand-home")).toBeNull();
    expect(root.querySelector(".look-banner")).toBeNull();
    // The sign-in screen carries the header too, above its heading.
    shell.showSignIn();
    expect(root.querySelector(".topbar")).not.toBeNull();
    expect(query("main.signin .home-story-beat h1").textContent).toBe(
      "Leave the desk.",
    );
  });

  it("goes home through onLeaveSession, never before pairing", () => {
    shell.showSession("s1", "build");
    query<HTMLButtonElement>("#session-menu").click();
    expect(root.querySelector('[data-sheet="session-menu"]')).not.toBeNull();
    query<HTMLButtonElement>("#session-menu-home").click();
    expect(root.querySelector('[data-sheet="session-menu"]')).toBeNull();
    expect(signal().left).toBe(1);
    shell.showSessions();
    query<HTMLButtonElement>("#brand-home").click();
    expect(signal().left).toBe(2);
    // Before pairing there is no home to show: the banner stays put.
    shell.showSignIn();
    query<HTMLButtonElement>("#brand-home").click();
    shell.showPair();
    query<HTMLButtonElement>("#brand-home").click();
    shell.showHosts();
    query<HTMLButtonElement>("#brand-home").click();
    expect(signal().left).toBe(2);
  });

  it("opens the New dialog from the session menu while a session is open", () => {
    shell.showSession("s1", "build");
    query<HTMLButtonElement>("#session-menu").click();
    query<HTMLButtonElement>("#session-menu-new").click();
    expect(root.querySelector('[data-sheet="session-menu"]')).toBeNull();
    expect(root.querySelector('[data-sheet="new"]')).not.toBeNull();
  });

  it("marks the topbar with the connection state for the host chip", () => {
    shell.showSessions();
    expect(query(".topbar").getAttribute("data-conn")).toBe("connecting");
    shell.setHostLabel("Host one");
    shell.setConnectionState("connected");
    expect(query(".topbar").getAttribute("data-conn")).toBe("connected");
    shell.setConnectionState("retrying in 2s");
    expect(query(".topbar").getAttribute("data-conn")).toBe("retrying in 2s");
  });

  it("draws the host link as wifi while connected and wifi-off otherwise", () => {
    shell.showSessions();
    shell.setHostLabel("Host one");
    shell.setConnectionState("connected");
    const slot = () => query("#conn-icon").getAttribute("data-icon");
    expect(slot()).toBe("wifi");
    expect(query("#conn-icon svg").getAttribute("stroke")).toBe("currentColor");
    shell.setConnectionState("failed: host is gone");
    expect(slot()).toBe("wifiOff");
    // A full re-render mounts the same icon in the current state.
    shell.showSessions();
    expect(slot()).toBe("wifiOff");
  });

  it("draws the session bar's controls as icons, with their names", () => {
    shell.showSession("s1", "build");
    expect(query("#session-back").getAttribute("aria-label")).toBe("Back to sessions");
    expect(query("#session-back svg")).not.toBeNull();
    expect(query("#session-back").textContent).toBe("");
    expect(query("#term-zoom-out svg")).not.toBeNull();
    expect(query("#term-zoom-in svg")).not.toBeNull();
    expect(query("#term-builder svg")).not.toBeNull();
    expect(query("#term-builder").textContent).toContain("Builder");
    // The Keys switch keeps its word beside a keyboard icon (the word
    // steps aside on a phone; the aria-label names it there).
    expect(query("#term-keys").textContent).toBe("Keys");
    expect(query("#term-keys svg")).not.toBeNull();
    expect(query("#term-keys").getAttribute("aria-label")).toBe("Show terminal keys");
    expect(query("#term-latest").getAttribute("aria-label")).toBe("Scroll to the latest output");
    expect(query("#term-latest").getAttribute("title")).toBe("Scroll to the latest output");
  });

  it("ends every view in the same UniverLab footer, after the main", () => {
    // The tab clicks below walk the phone's three home tabs.
    const realMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({
      matches: query === "(pointer: fine)",
    })) as unknown as typeof globalThis.matchMedia;
    try {
    const expectFooter = (): void => {
      const footer = root.querySelector("footer.look-colophon");
      expect(footer).not.toBeNull();
      // The footer is a sibling after </main>: at the end of the scroll,
      // never overlaying the view's own widgets.
      expect(footer?.previousElementSibling?.tagName).toBe("MAIN");
      expect(footer?.parentElement).toBe(root);
      const html = footer?.innerHTML ?? "";
      expect(footer?.textContent).toContain("Canopy remote");
      expect(html).toContain("/look/colophon/frieze-1920.avif");
      expect(html).toContain('class="seal" href="https://github.com/UniverLab/univerlab"');
      expect(html).not.toContain("sello-lacre");
      expect(html).toContain('href="https://univerlab.org/canopy/"');
      expect(html).toContain('href="https://univerlab.org/"');
      expect(html).toContain('href="https://github.com/UniverLab/canopy-web"');
      expect(html).toContain('href="https://univerlab.org/privacy/"');
      expect(html).toContain('href="https://univerlab.org/terms/"');
    };
    shell.showSignIn();
    expectFooter();
    shell.showPair();
    expectFooter();
    shell.showHosts();
    expectFooter();
    shell.showSessions();
    expectFooter();
    // The graphs home tab shares the sessions route's template, footer kept.
    query<HTMLButtonElement>('[data-tab="graphs"]').click();
    expect(root.querySelector("#session-list")).not.toBeNull();
    expectFooter();
    query<HTMLButtonElement>('[data-tab="sessions"]').click();
    // The session view is full screen: no footer while it shows.
    shell.showSession("s1", "build");
    expect(root.querySelector("footer.look-colophon")).toBeNull();
    expect(root.querySelector("main.session-view")).not.toBeNull();
    } finally {
      globalThis.matchMedia = realMatchMedia;
    }
  });

  it("fills the session view with the terminal and key bar, no chrome", () => {
    shell.showSession("s1", "build");
    const main = query("main.session-view");
    expect(main.querySelector("#term-pane")).not.toBeNull();
    expect(main.querySelectorAll("#keybar .key").length).toBe(12);
    expect(main.querySelector("#term-builder")).not.toBeNull();
    // The quick input is gone: the terminal is the input, no text field above the keybar.
    expect(main.querySelector("#quick-input-text")).toBeNull();
    expect(main.querySelector("#quick-input-send")).toBeNull();
    // Full screen: the header and the footer stay out while a session is
    // open, and the hamburger opens the session menu.
    expect(root.querySelector(".topbar")).toBeNull();
    expect(root.querySelector("footer.look-colophon")).toBeNull();
    expect(main.querySelector("#session-menu")?.getAttribute("aria-label")).toBe("Open session menu");
  });

  it("says what signing in shares before the click", () => {
    shell.showSignIn();
    const note = query(".home-privacy");
    expect(note?.tagName).toBe("P");
    expect(note?.textContent).toMatch(
      /^Signing in shares your GitHub username and numeric id with this relay, kept in a 30-day session cookie\./,
    );
    expect(note?.textContent).toContain("Your sessions travel encrypted between your browser and your machine.");
    expect(
      root.querySelector('.signin a[href="https://univerlab.org/privacy/"]')?.textContent,
    ).toBe("Privacy");
  });

  it("marks the body with the current view", () => {
    shell.showSession("s1", "build");
    expect(document.body.dataset.view).toBe("session");
    shell.showSessions();
    expect(document.body.dataset.view).toBe("sessions");
  });

  it("shows the pair form with the header once logged in", () => {
    shell.setLogin("octo");
    shell.showPair("7K3QH-M9P2X");
    expect(query(".topbar .login").textContent).toBe("octo");
    expect(query<HTMLInputElement>("#pair-code").value).toBe("7K3QH-M9P2X");
    shell.setOnlineHosts([{ host_id: "h1", label: "Host one" }]);
    query<HTMLInputElement>("#pair-code").value = "7K3QH-M9P2X";
    query<HTMLFormElement>("#pair-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(calls.pairs).toHaveLength(1);
    expect(calls.pairs[0]?.hostId).toBe("h1");
  });

  it("never pairs with a host whose sign-in expired", () => {
    shell.setLogin("octo");
    shell.setOnlineHosts([{ host_id: "h1", label: "Host one", state: "needs_login" }]);
    shell.showPair("7K3QH-M9P2X");
    query<HTMLFormElement>("#pair-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(calls.pairs).toHaveLength(0);
    expect(query("#pair-error").textContent).toBe("No hosts online");
  });

  it("never pairs with a host that is reconnecting", () => {
    shell.setLogin("octo");
    shell.setOnlineHosts([{ host_id: "h1", label: "Host one", state: "reconnecting" }]);
    shell.showPair("7K3QH-M9P2X");
    query<HTMLFormElement>("#pair-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(calls.pairs).toHaveLength(0);
    expect(query("#pair-error").textContent).toBe("No hosts online");
  });

  it("shows the host picker with connect buttons", () => {
    shell.setLogin("octo");
    shell.setPairedHosts([
      { host_id: "h1", label: "Host one" },
      { host_id: "h2", label: "Host two" },
    ]);
    shell.showHosts();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-connect]")];
    expect(buttons).toHaveLength(2);
    buttons[0]?.click();
    expect(signal().connected).toEqual(["h1"]);
  });

  it("renders the sessions route with header, list and actions", () => {
    shell.setLogin("octo");
    shell.setHostLabel("Host one");
    shell.setConnectionState("connected");
    store.replace([
      {
        id: "s1",
        name: "build",
        cli: "muse",
        model: "spark",
        workdir: "/home/u/proj",
        status: "running",
        kind: "agent",
        lastOutputAt: Date.now() - 30_000,
      },
    ]);
    shell.showSessions();
    expect(query(".topbar .login").textContent).toBe("octo");
    expect(query(".topbar .host").textContent).toBe("Host one");
    expect(root.querySelector(".conn-banner")).toBeNull();
    const row = query<HTMLButtonElement>('[data-session="s1"]');
    expect(row.querySelector(".session-name")?.textContent).toBe("build");
    row.click();
    expect(signal().opened).toEqual(["s1"]);
    query<HTMLButtonElement>("#session-new").click();
    expect(root.querySelector("#new-form")).not.toBeNull();
    query<HTMLButtonElement>("#new-close").click();
    expect(root.querySelector(".sheet-overlay")).toBeNull();
    // Disconnect rides the header beside the host chip — nothing below.
    expect(root.querySelector("main #conn-disconnect")).toBeNull();
    query<HTMLButtonElement>(".topbar #conn-disconnect").click();
    expect(signal().disconnects).toBe(1);
  });

  it("updates the list when the store changes", () => {
    shell.showSessions();
    expect(root.querySelector(".session-list")).toBeNull();
    store.add({
      id: "s1",
      name: "build",
      cli: "",
      model: "",
      workdir: "",
      status: "running",
      kind: "terminal",
      lastOutputAt: null,
    });
    expect(root.querySelector('[data-session="s1"]')).not.toBeNull();
  });

  it("opens the session view with key bar and builder", () => {
    shell.showSession("s1", "build");
    expect(query(".session-title").textContent).toBe("build");
    const keys = [...root.querySelectorAll<HTMLButtonElement>("#keybar .key")];
    expect(keys).toHaveLength(12);
    keys[0]?.click();
    expect(calls.keys.map((bytes) => [...bytes])).toEqual([[0x1b]]);

    // The quick input is gone: the terminal is the input, no text field above the keybar.
    expect(root.querySelector("#quick-input-text")).toBeNull();
    expect(root.querySelector("#quick-input-send")).toBeNull();

    // The Builder button lives in the controls row and opens the sheet.
    const builder = query<HTMLButtonElement>("#term-builder");
    expect(builder.closest(".term-controls")).not.toBeNull();
    builder.click();
    expect(root.querySelector("#builder-form")).not.toBeNull();
    query<HTMLButtonElement>("#builder-close").click();
    query<HTMLButtonElement>("#session-back").click();
    expect(signal().left).toBe(1);
  });

  it("pastes the clipboard through the input frame with no carriage return", async () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const holder = navigator as unknown as Record<string, unknown>;
    const prev = holder["clipboard"];
    const had = "clipboard" in navigator;
    Object.defineProperty(navigator, "clipboard", {
      value: { readText: async (): Promise<string> => "/resume abc123" },
      configurable: true,
      writable: true,
    });
    try {
      expect(query("#term-copy").nextElementSibling).toBe(query("#term-dictate"));
      expect(query("#term-dictate").nextElementSibling).toBe(query("#term-paste"));
      query<HTMLButtonElement>("#term-paste").click();
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      expect(calls.keys.map((bytes) => new TextDecoder().decode(bytes))).toEqual(["/resume abc123"]);
    } finally {
      if (had) {
        Object.defineProperty(navigator, "clipboard", { value: prev, configurable: true, writable: true });
      } else {
        delete holder["clipboard"];
      }
    }
  });

  it("opens the hand-paste box when the browser refuses the clipboard", async () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const holder = navigator as unknown as Record<string, unknown>;
    const prev = holder["clipboard"];
    const had = "clipboard" in navigator;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true, writable: true });
    try {
      query<HTMLButtonElement>("#term-paste").click();
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      const area = root.querySelector<HTMLTextAreaElement>("#paste-text");
      expect(area).not.toBeNull();
      area!.value = "hand pasted";
      root.querySelector<HTMLFormElement>("#paste-form")!.requestSubmit();
      expect(calls.keys.map((bytes) => new TextDecoder().decode(bytes))).toEqual(["hand pasted"]);
      expect(root.querySelector("#paste-form")).toBeNull();
    } finally {
      if (had) {
        Object.defineProperty(navigator, "clipboard", { value: prev, configurable: true, writable: true });
      } else {
        delete holder["clipboard"];
      }
    }
  });

  it("latches Ctrl and Shift for exactly one key", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const ctrl = query<HTMLButtonElement>('#keybar .key[data-key="ctrl"]');
    const tab = query<HTMLButtonElement>('#keybar .key[data-key="tab"]');
    const shift = query<HTMLButtonElement>('#keybar .key[data-key="shift"]');
    ctrl.click();
    expect(ctrl.getAttribute("aria-pressed")).toBe("true");
    expect(calls.keys).toHaveLength(0);
    // A second tap releases without sending.
    ctrl.click();
    expect(ctrl.getAttribute("aria-pressed")).toBe("false");
    expect(calls.keys).toHaveLength(0);
    // Latched Ctrl turns the phone keyboard's c into 0x03, then releases.
    ctrl.click();
    handles[0]?.emitInput("c");
    expect(calls.inputs.map((bytes) => [...bytes])).toEqual([[0x03]]);
    expect(ctrl.getAttribute("aria-pressed")).toBe("false");
    // Latched Shift turns the bar's Tab into back-tab, then releases.
    shift.click();
    tab.click();
    expect(calls.keys.map((bytes) => [...bytes])).toEqual([[0x1b, 0x5b, 0x5a]]);
    expect(shift.getAttribute("aria-pressed")).toBe("false");
  });

  it("forwards a focus report unchanged, leaving the latch armed", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const ctrl = query<HTMLButtonElement>('#keybar .key[data-key="ctrl"]');
    ctrl.click();
    expect(ctrl.getAttribute("aria-pressed")).toBe("true");
    // The focus-in report from tapping the terminal is xterm's own, not
    // typing: it goes out as-is and spends nothing.
    handles[0]?.emitInput("\x1b[I");
    expect(calls.inputs.map((bytes) => [...bytes])).toEqual([[0x1b, 0x5b, 0x49]]);
    expect(ctrl.getAttribute("aria-pressed")).toBe("true");
    // The armed latch still applies to the next typed key.
    handles[0]?.emitInput("c");
    expect(calls.inputs.map((bytes) => [...bytes])).toEqual([
      [0x1b, 0x5b, 0x49],
      [0x03],
    ]);
    expect(ctrl.getAttribute("aria-pressed")).toBe("false");
  });

  it("sends typed c as 0x03 with Ctrl latched, then releases", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const ctrl = query<HTMLButtonElement>('#keybar .key[data-key="ctrl"]');
    ctrl.click();
    handles[0]?.emitInput("c");
    expect(calls.inputs.map((bytes) => [...bytes])).toEqual([[0x03]]);
    expect(ctrl.getAttribute("aria-pressed")).toBe("false");
  });

  it("sends typed a as A with Shift latched, then releases", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const shift = query<HTMLButtonElement>('#keybar .key[data-key="shift"]');
    shift.click();
    handles[0]?.emitInput("a");
    expect(calls.inputs.map((bytes) => [...bytes])).toEqual([[0x41]]);
    expect(shift.getAttribute("aria-pressed")).toBe("false");
  });

  it("focuses the terminal when arming a latch, never when releasing", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const ctrl = query<HTMLButtonElement>('#keybar .key[data-key="ctrl"]');
    const shift = query<HTMLButtonElement>('#keybar .key[data-key="shift"]');
    const focuses = () => handles[0]?.focuses ?? -1;
    ctrl.click();
    expect(focuses()).toBe(1);
    // Releasing the latch touches nothing.
    ctrl.click();
    expect(focuses()).toBe(1);
    shift.click();
    expect(focuses()).toBe(2);
    shift.click();
    expect(focuses()).toBe(2);
  });

  it("sends Ctrl+Backspace as BS and releases the latch", () => {
    shell.showSession("s1", "build");
    const ctrl = query<HTMLButtonElement>('#keybar .key[data-key="ctrl"]');
    const backspace = query<HTMLButtonElement>('#keybar .key[data-key="backspace"]');
    ctrl.click();
    expect(ctrl.getAttribute("aria-pressed")).toBe("true");
    backspace.click();
    expect(calls.keys.map((bytes) => [...bytes])).toEqual([[0x08]]);
    expect(ctrl.getAttribute("aria-pressed")).toBe("false");
    // Unlatched Backspace is DEL.
    backspace.click();
    expect(calls.keys.map((bytes) => [...bytes])).toEqual([[0x08], [0x7f]]);
  });

  it("mounts the terminal on ensureTerminal and writes to it", () => {
    shell.showSession("s1", "build");
    expect(root.querySelector(".term-host")).toBeNull();
    shell.ensureTerminal("s1", 80, 24);
    expect(root.querySelector(".term-host")).not.toBeNull();
    expect(handles).toHaveLength(1);
    shell.writeTerminal(new TextEncoder().encode("hi"));
    expect(handles[0]?.written).toEqual([new TextEncoder().encode("hi")]);
    // Same size: no remount.
    shell.ensureTerminal("s1", 80, 24);
    expect(handles).toHaveLength(1);
    // Another session's snapshot: ignored.
    shell.ensureTerminal("s2", 80, 24);
    expect(handles).toHaveLength(1);
    // Terminal input flows to the host.
    handles[0]?.emitInput("x");
    expect(calls.inputs.map((bytes) => [...bytes])).toEqual([[0x78]]);
  });

  it("focuses the terminal once on attach under a fine pointer", async () => {
    const realMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({
      matches: query === "(pointer: fine)",
    })) as unknown as typeof globalThis.matchMedia;
    try {
      shell.showSession("s1", "build");
      shell.ensureTerminal("s1", 80, 24);
      await Promise.resolve();
      expect(handles[0]?.focuses).toBe(1);
      // A remount focuses its own attach, never the stale one.
      shell.ensureTerminal("s1", 100, 40);
      await Promise.resolve();
      expect(handles[0]?.focuses).toBe(1);
      expect(handles[1]?.focuses).toBe(1);
    } finally {
      globalThis.matchMedia = realMatchMedia;
    }
  });

  it("leaves the terminal unfocused on attach without a fine pointer", async () => {
    const realMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof globalThis.matchMedia;
    try {
      shell.showSession("s1", "build");
      shell.ensureTerminal("s1", 80, 24);
      await Promise.resolve();
      expect(handles[0]?.focuses).toBe(0);
    } finally {
      globalThis.matchMedia = realMatchMedia;
    }
  });

  it("offers no size row on any session, with no switch", () => {
    shell.showSession("s1", "build");
    expect(root.querySelector(".term-size")).toBeNull();
    expect(root.querySelector("#term-size-scale")).toBeNull();
    expect(root.querySelector("#term-size-value")).toBeNull();
    expect(root.querySelector("#term-control-size")).toBeNull();
    expect(root.querySelector(".term-size-toggle")).toBeNull();
    expect(root.querySelector(".term-size-note")).toBeNull();
    expect(calls.controlSizes).toEqual([]);
    // Mounting starts the assert; with no layout yet nothing goes out.
    shell.ensureTerminal("s1", 80, 24);
    expect(calls.controlSizes).toEqual([]);
  });

  // happy-dom has no layout: a 400 × 320 px panel and a grid whose
  // natural size follows the newest handle at 8 × 16 px cells, so the
  // size that fits the panel is 50 × 20 whatever the host's size is.
  const layOutPanel = (): void => {
    const handle = handles[handles.length - 1];
    const fit = root.querySelector<HTMLElement>(".term-fit");
    const pane = root.querySelector<HTMLElement>(".term-pane");
    const host = root.querySelector<HTMLElement>(".term-host");
    if (!handle || !fit || !pane || !host) {
      throw new Error("no terminal to lay out");
    }
    Object.defineProperty(fit, "clientWidth", { value: 400, configurable: true });
    Object.defineProperty(fit, "clientHeight", { value: 320, configurable: true });
    Object.defineProperty(pane, "clientWidth", { value: 416, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 320, configurable: true });
    Object.defineProperty(host, "scrollWidth", { get: () => handle.cols * 8, configurable: true });
    Object.defineProperty(host, "scrollHeight", { get: () => handle.rows * 16, configurable: true });
  };

  const layOutAndSettle = (): void => {
    layOutPanel();
    vi.advanceTimersByTime(1000);
  };

  it("asserts the size that fits this panel, never the host's own", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    // The panel's own size, asserted at once: re-sending the host's
    // 80 × 24 would change nothing.
    expect(calls.controlSizes).toEqual([{ cols: 50, rows: 20 }]);
    expect(handles).toHaveLength(1);
    expect(handles[0]?.resizes).toEqual([{ cols: 50, rows: 20 }]);
    // Width-fitted, never owner-scaled: the scale fills the panel width.
    expect(query(".term-pane").hasAttribute("data-size-owner")).toBe(true);
    expect(query<HTMLElement>(".term-fit").dataset.scale).toBe("1");
    // The host's snapshot at the asserted size keeps the terminal as is.
    shell.ensureTerminal("s1", 50, 20);
    expect(handles).toHaveLength(1);
    expect(calls.controlSizes).toHaveLength(1);
  });

  it("re-asserts the fitted size when a remount brings the host's size back", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    // A remount (a changed host size): the fresh terminal is laid out and
    // the size that fits the panel goes out again.
    shell.ensureTerminal("s1", 100, 40);
    expect(handles).toHaveLength(2);
    layOutAndSettle();
    expect(calls.controlSizes).toEqual([
      { cols: 50, rows: 20 },
      { cols: 50, rows: 20 },
    ]);
    expect(handles[1]?.resizes).toEqual([{ cols: 50, rows: 20 }]);
  });

  it("steps the asserted size with the +/− resize buttons", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    // The − button widens the PTY by a step (smaller text): a resize frame
    // goes out at once.
    query<HTMLButtonElement>("#term-zoom-out").click();
    expect(calls.controlSizes).toEqual([
      { cols: 50, rows: 20 },
      { cols: 60, rows: 20 },
    ]);
    expect(handles[0]?.resizes.at(-1)).toEqual({ cols: 60, rows: 20 });
    // …and the + button narrows it back (bigger text).
    query<HTMLButtonElement>("#term-zoom-in").click();
    expect(calls.controlSizes.at(-1)).toEqual({ cols: 50, rows: 20 });
    expect(handles[0]?.resizes.at(-1)).toEqual({ cols: 50, rows: 20 });
    expect(released).toBe(0);
  });

  it("releases the size when leaving the session", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    expect(calls.controlSizes).toEqual([{ cols: 50, rows: 20 }]);
    // Leaving the view releases the size so the host is not left on this
    // panel's grid; nothing else goes out.
    shell.showSessions();
    expect(calls.controlSizes).toHaveLength(1);
    expect(released).toBe(1);
  });

  it("sends release before detach when leaving through SessionController", () => {
    const frames: Record<string, unknown>[] = [];
    const controller = new SessionController({
      send: (raw) => {
        frames.push(JSON.parse(raw) as Record<string, unknown>);
        return true;
      },
      terminal: () => null,
    });
    const wired = createShell(
      root,
      store,
      {
        ...calls,
        onControlSize: (cols, rows) => {
          controller.sendResize(cols, rows);
        },
        onReleaseSize: () => {
          controller.releaseSize();
        },
        onLeaveSession: () => {
          wired.showSessions();
          controller.close();
        },
      },
      {
        terminalFactory: (_host, cols, rows) => {
          const handle = new FakeHandle(cols, rows);
          handles.push(handle);
          return handle;
        },
        catalog,
      },
    );
    wired.showSession("s1", "build");
    controller.open("s1");
    wired.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    frames.length = 0;
    query<HTMLButtonElement>("#session-back").click();
    expect(frames).toEqual([
      { t: "resize_release", id: "s1" },
      { t: "detach", id: "s1" },
    ]);
    wired.dispose();
  });

  it("follows a foreign resized frame in place and takes it back on tap", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    expect(calls.controlSizes).toEqual([{ cols: 50, rows: 20 }]);
    handles[0]?.write(new TextEncoder().encode("kept"));
    // Another device asserts 120 × 40: followed in place, answered with
    // nothing.
    shell.sessionResized("s1", 120, 40);
    expect(handles).toHaveLength(1);
    expect(handles[0]?.resizes).toEqual([
      { cols: 50, rows: 20 },
      { cols: 120, rows: 40 },
    ]);
    expect(handles[0]?.written).toHaveLength(1);
    // A snapshot at the new size does not remount.
    shell.ensureTerminal("s1", 120, 40);
    expect(handles).toHaveLength(1);
    // Another session's frame changes nothing.
    shell.sessionResized("s2", 90, 20);
    expect(handles[0]?.resizes).toHaveLength(2);
    expect(calls.controlSizes).toHaveLength(1);
    // The next tap on the terminal takes this device's size back.
    query<HTMLElement>("#term-pane").click();
    expect(calls.controlSizes).toEqual([
      { cols: 50, rows: 20 },
      { cols: 50, rows: 20 },
    ]);
    expect(handles[0]?.resizes.at(-1)).toEqual({ cols: 50, rows: 20 });
    // The echo of the re-assert is followed no further.
    shell.sessionResized("s1", 50, 20);
    expect(calls.controlSizes).toHaveLength(2);
  });

  it("asserts the fitted size on mount with no layout yet", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    // Nothing measurable yet in happy-dom: the size goes out once laid out.
    layOutAndSettle();
    expect(calls.controlSizes).toEqual([{ cols: 50, rows: 20 }]);
    expect(handles[0]?.resizes).toEqual([{ cols: 50, rows: 20 }]);
  });

  it("keeps the terminal across state changes", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    shell.writeTerminal(new TextEncoder().encode("hi"));
    shell.setConnectionState("retrying in 2s");
    expect(query(".conn-banner").textContent).toContain("retrying in 2s");
    expect(handles).toHaveLength(1);
    expect(handles[0]?.disposed).toBe(false);
    expect(handles[0]?.written).toEqual([new TextEncoder().encode("hi")]);
  });

  it("disposes the terminal when leaving the session route", () => {
    const leaves: (() => void)[] = [
      () => shell.showPair(),
      () => shell.showHosts(),
      () => shell.showSignIn(),
      () => shell.showSessions(),
    ];
    for (const leave of leaves) {
      shell.showSession("s1", "build");
      shell.ensureTerminal("s1", 80, 24);
      expect(root.querySelector(".term-host")).not.toBeNull();
      const handle = handles[handles.length - 1];
      leave();
      expect(handle?.disposed).toBe(true);
      expect(root.querySelector(".term-host")).toBeNull();
    }
  });

  it("shows the ↓ latest button while scrolled up", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const latest = query<HTMLButtonElement>("#term-latest");
    expect(latest.hidden).toBe(true);
    handles[0]?.emitScroll(false);
    expect(latest.hidden).toBe(false);
    latest.click();
    expect(latest.hidden).toBe(true);
  });

  it("floats the latest button over the terminal card, not in the toolbar", () => {
    shell.showSession("s1", "build");
    const latest = query<HTMLButtonElement>("#term-latest");
    expect(latest.closest(".term-controls")).toBeNull();
    expect(latest.parentElement?.classList.contains("term-stage")).toBe(true);
    expect(latest.parentElement?.querySelector(":scope > #term-pane")).not.toBeNull();
    // Icon-only everywhere: the aria-label names it.
    expect(latest.textContent?.trim()).toBe("");
    expect(latest.querySelector("svg")).not.toBeNull();
  });

  it("in fullscreen shows latest by the steps up pending, not the pane's scroll", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    const latest = query<HTMLButtonElement>("#term-latest");
    const pane = query<HTMLElement>("#term-pane");
    expect(latest.hidden).toBe(true);
    // A fullscreen app paints from the frame's top, and the pane's own scroll
    // no longer shows the button: only the count of steps up does (see
    // terminal-alt-steps.test.ts for the count).
    handles[0]?.emitBufferChange(true);
    expect(latest.hidden).toBe(true);
    pane.scrollTop = 120;
    pane.dispatchEvent(new Event("scroll"));
    expect(latest.hidden).toBe(true);
    // Back to the shell: follow resumes and the button stays hidden at the end.
    handles[0]?.emitBufferChange(false);
    expect(latest.hidden).toBe(true);
  });

  it("shows retry and pair-again on failure", () => {
    shell.showSessions();
    shell.setConnectionState("failed: Too many devices connected");
    expect(query(".conn-banner").textContent).toContain("failed: Too many devices connected");
    query<HTMLButtonElement>("#conn-retry").click();
    expect(signal().retries).toBe(1);
    shell.setConnectionState(`failed: ${connectFailMessage("unknown_device")}`);
    query<HTMLButtonElement>("#conn-pair-again").click();
    expect(signal().pairAgains).toBe(1);
  });

  it("shows the exit badge for the open session", () => {
    shell.showSession("s1", "build");
    shell.showSessionExited(1);
    const badge = query("#session-exit");
    expect(badge.textContent).toBe("exited (1)");
    expect((badge as HTMLElement).hidden).toBe(false);
  });

  it("resizes the terminal with the +/− buttons", () => {
    shell.showSession("s1", "build");
    shell.ensureTerminal("s1", 80, 24);
    layOutAndSettle();
    expect(calls.controlSizes).toEqual([{ cols: 50, rows: 20 }]);
    // The press remembers the stepped width and asserts it at once: −
    // widens (smaller text), + narrows (bigger text).
    query<HTMLButtonElement>("#term-zoom-out").click();
    expect(calls.controlSizes.at(-1)).toEqual({ cols: 60, rows: 20 });
    query<HTMLButtonElement>("#term-zoom-in").click();
    expect(calls.controlSizes.at(-1)).toEqual({ cols: 50, rows: 20 });
    expect(handles).toHaveLength(1);
  });

  it("hides and shows the key bar with the Keys switch, remembered per device", () => {
    // The phone's choice: pin the coarse-pointer premise the computer
    // layout now branches on (happy-dom defaults to a wide window).
    const realMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof globalThis.matchMedia;
    try {
      localStorage.clear();
      localStorage.setItem(KEYBAR_KEY, "1");
      shell.showSession("s1", "build");
      const toggle = query<HTMLButtonElement>("#term-keys");
      const bar = query<HTMLElement>("#keybar");
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(bar.hidden).toBe(false);
      toggle.click();
      expect(bar.hidden).toBe(true);
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      expect(localStorage.getItem(KEYBAR_KEY)).toBe("0");
      // A fresh paint remembers the hidden choice.
      shell.showSession("s1", "build");
      expect(query<HTMLElement>("#keybar").hidden).toBe(true);
      expect(query<HTMLButtonElement>("#term-keys").getAttribute("aria-pressed")).toBe("false");
      // And the switch shows it again without touching resize or builder.
      query<HTMLButtonElement>("#term-keys").click();
      expect(query<HTMLElement>("#keybar").hidden).toBe(false);
      expect(query("#term-zoom-in")).not.toBeNull();
      expect(query("#term-builder")).not.toBeNull();
      expect(localStorage.getItem(KEYBAR_KEY)).toBe("1");
    } finally {
      globalThis.matchMedia = realMatchMedia;
    }
  });

  it("spawns from the New sheet and opens the spawned session", () => {
    shell.showSessions();
    query<HTMLButtonElement>("#session-new").click();
    expect(root.querySelector("#new-form")).not.toBeNull();
    query<HTMLInputElement>("#new-directory").value = "/home/u/demo";
    query<HTMLInputElement>("#new-name").value = "build";
    query<HTMLFormElement>("#new-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(calls.spawns).toHaveLength(1);
    expect(calls.spawns[0]?.spawn).toEqual({
      kind: "agent",
      cli: "muse",
      workdir: "/home/u/demo",
      name: "build",
    });
    shell.sheetSpawned(calls.spawns[0]?.req ?? "", "s9");
    expect(signal().opened).toEqual(["s9"]);
    expect(root.querySelector(".sheet-overlay")).toBeNull();
  });

  it("confirms a spawn once, at the top of the opened session", () => {
    shell.showSessions();
    query<HTMLButtonElement>("#session-new").click();
    query<HTMLInputElement>("#new-directory").value = "/home/u/demo";
    query<HTMLFormElement>("#new-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    shell.sheetSpawned(calls.spawns[0]?.req ?? "", "s9");
    shell.showSession("s9", "build");
    // The computer layout parks the flash in the notices row under the
    // chrome; the phone layout leads the view with it. Either way it is
    // the first thing the opened session shows.
    const flash = query("main.session-view .flash-ok");
    expect(flash.textContent).toBe("Session started");
    expect(flash.getAttribute("role")).toBe("status");
    // A later render of the same session shows no confirmation.
    shell.showSession("s9", "build");
    expect(root.querySelector("main.session-view .flash-ok")).toBeNull();
  });

  it("created_session_shows_name_immediately", () => {
    calls.onOpenSession = (id: string, spawnName?: string) => {
      signal().opened.push(id);
      shell.showSession(id, openSessionName(id, store, spawnName));
    };
    shell.showSessions();
    query<HTMLButtonElement>("#session-new").click();
    query<HTMLInputElement>("#new-directory").value = "/home/u/demo";
    query<HTMLInputElement>("#new-name").value = "rubidio";
    query<HTMLFormElement>("#new-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(calls.spawns[0]?.spawn.name).toBe("rubidio");
    const id = "08dbd6bd-7a1c-4d2e-9f3a-5b6c7d8e9f01";
    shell.sheetSpawned(calls.spawns[0]?.req ?? "", id);
    expect(signal().opened).toEqual([id]);
    expect(query(".session-title").textContent).toBe("rubidio");
    expect(document.title).toBe(sessionTitle("rubidio"));
    expect(query(".session-title").textContent).not.toContain("08dbd6bd");
    expect(document.title).not.toContain("08dbd6bd");
    store.add({
      id,
      name: "rubidio",
      cli: "muse",
      model: "",
      workdir: "/home/u/demo",
      status: "running",
      kind: "agent",
      lastOutputAt: null,
    });
    expect(query(".session-title").textContent).toBe("rubidio");
    expect(document.title).toBe(sessionTitle("rubidio"));
    shell.showSessions();
    expect(root.querySelector(`[data-session="${id}"] .session-name`)?.textContent).toBe("rubidio");
  });

  it("keeps the New form when the spawn fails", () => {
    sendable = false;
    shell.showSessions();
    query<HTMLButtonElement>("#session-new").click();
    query<HTMLInputElement>("#new-directory").value = "/home/u/demo";
    query<HTMLFormElement>("#new-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(query("#new-error").textContent).toBe("Not connected");
    expect(root.querySelector("#new-form")).not.toBeNull();
    expect(query<HTMLInputElement>("#new-directory").value).toBe("/home/u/demo");
  });

  it("shows a spawn error beside the directory field", () => {
    shell.showSessions();
    query<HTMLButtonElement>("#session-new").click();
    query<HTMLInputElement>("#new-directory").value = "/home/u/demo";
    query<HTMLFormElement>("#new-form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    shell.sheetError("unknown workdir: /home/u/demo", calls.spawns[0]?.req ?? "", "unknown_project");
    const error = query<HTMLElement>("#new-directory-error");
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe("unknown workdir: /home/u/demo");
  });

  it("shows no sheet for an old host's req-less unknown-frame error", () => {
    // A host too old to know resize_release answers an error with no req:
    // with nothing pending neither sheet claims it and nothing renders.
    expect(() =>
      shell.sheetError("unknown frame: resize_release", null, "unknown_frame"),
    ).not.toThrow();
    expect(root.querySelector("#builder-error")?.textContent ?? "").toBe("");
    expect(root.querySelector("#new-error")?.textContent ?? "").toBe("");
    expect(root.querySelector(".sheet-overlay")).toBeNull();
  });

  it("sends the composer's text from the Builder", () => {
    shell.showSession("s1", "build");
    query<HTMLButtonElement>("#term-builder").click();
    expect(root.querySelector("#builder-form")).not.toBeNull();
    const area = query<HTMLTextAreaElement>("#builder-text");
    area.value = "ship it";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    query<HTMLButtonElement>("#builder-send").click();
    expect(root.querySelector("#builder-choice")).not.toBeNull();
    expect(calls.draftSends).toHaveLength(0);
    query<HTMLButtonElement>("#builder-send-now").click();
    expect(calls.draftSends).toHaveLength(1);
    expect(calls.draftSends[0]?.draft).toEqual({
      sections: [{ title: "instruction", content: "ship it" }],
      skills: [],
    });
    shell.sheetOk(calls.draftSends[0]?.req ?? "");
    expect(root.querySelector(".sheet-overlay")).toBeNull();
  });

  it("closes an open sheet on a route change", () => {
    shell.showSessions();
    query<HTMLButtonElement>("#session-new").click();
    expect(root.querySelector(".sheet-overlay")).not.toBeNull();
    shell.showSession("s1", "build");
    expect(root.querySelector(".sheet-overlay")).toBeNull();

    query<HTMLButtonElement>("#term-builder").click();
    expect(root.querySelector("#builder-form")).not.toBeNull();
    shell.showSessions();
    expect(root.querySelector(".sheet-overlay")).toBeNull();
  });
});
