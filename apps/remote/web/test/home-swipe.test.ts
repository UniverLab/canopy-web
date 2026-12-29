// SPDX-License-Identifier: Apache-2.0
// The home's swipe between Files, Sessions and Graphs: a swipe moves to
// the neighbouring tab and remembers it like a tap does, the ends do not
// wrap, a vertical drag and a drag from a session card never switch or
// open, and each tab keeps the page scroll it left.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { HOME_TAB_KEY } from "../src/graph-route.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore } from "../src/sessions.js";

const opened: string[] = [];

const CALLBACKS: ShellCallbacks = {
  onPair: () => {},
  onConnect: () => {},
  onDisconnect: () => {},
  onRetry: () => {},
  onPairAgain: () => {},
  onOpenSession: (id) => {
    opened.push(id);
  },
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

function session(id: string, name: string): SessionItem {
  return {
    id,
    name,
    cli: "muse",
    model: "spark",
    workdir: "/home/u/demo",
    status: "running",
    kind: "agent",
    lastOutputAt: 1793100000_000,
  };
}

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "gradient.png",
    mime: "image/png",
    size: 4096,
    caption: "colour wash",
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

interface HomeHarness {
  root: HTMLDivElement;
  shell: Shell;
}

/** The home with one session; Files is on only when the shelf is enabled. */
function homeHarness(files: boolean): HomeHarness {
  localStorage.removeItem(HOME_TAB_KEY);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sessions = new SessionStore();
  const shelf = new ShelfController({ send: () => true, sessions });
  const shell = createShell(root, sessions, CALLBACKS, { shelf });
  sessions.replace([session("s1", "build")]);
  if (files) {
    shelf.handleHello(["shelf"]);
    shelf.handleAdded(shelfItem());
  }
  shell.showSessions();
  return { root, shell };
}

/** A pointer swipe from `fromX` to `toX`, started on `start` (the row by default). */
function swipe(root: HTMLElement, fromX: number, toX: number, start?: HTMLElement, toY = 100): void {
  const row = root.querySelector<HTMLElement>(".swipe-panes");
  expect(row).not.toBeNull();
  const target = start ?? row!;
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: fromX, clientY: 100 }));
  target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: toX, clientY: toY }));
  target.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: toX, clientY: toY }));
}

function shownPane(root: HTMLElement): string | null {
  return root.querySelector(".swipe-panes")?.getAttribute("data-pane") ?? null;
}

let shell: Shell | null = null;

// The swipe walks the phone's three home tabs, so pin the phone layout:
// the runner's viewport otherwise reports a desktop match.
let realMatchMedia: typeof globalThis.matchMedia;

beforeEach(() => {
  opened.length = 0;
  realMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof globalThis.matchMedia;
});

afterEach(() => {
  shell?.dispose();
  shell = null;
  document.body.innerHTML = "";
  globalThis.matchMedia = realMatchMedia;
  localStorage.removeItem(HOME_TAB_KEY);
  Reflect.deleteProperty(document.documentElement, "scrollTop");
});

describe("home swipe", () => {
  it("swipes between Sessions and Graphs and remembers the tab", () => {
    const home = homeHarness(true);
    shell = home.shell;
    const { root } = home;
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("graphs");
    expect(localStorage.getItem(HOME_TAB_KEY)).toBe("graphs");
    expect(root.querySelector<HTMLElement>("#home-pane-graphs")?.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>("#home-pane-sessions")?.hidden).toBe(true);
    expect(root.querySelector('[data-tab="graphs"]')?.getAttribute("aria-selected")).toBe("true");

    swipe(root, 100, 300);
    expect(shownPane(root)).toBe("sessions");
    expect(localStorage.getItem(HOME_TAB_KEY)).toBe("sessions");
  });

  it("does not wrap around at either end", () => {
    const home = homeHarness(true);
    shell = home.shell;
    const { root } = home;
    // Sessions sits in the middle: a right swipe reveals Files, a left one Graphs.
    swipe(root, 100, 300);
    expect(shownPane(root)).toBe("files");
    swipe(root, 100, 300);
    expect(shownPane(root)).toBe("files");

    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("sessions");
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("graphs");
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("graphs");
  });

  it("lays the tabs out Files, Sessions, Graphs, and without Files Sessions, Graphs", () => {
    const withFiles = homeHarness(true);
    shell = withFiles.shell;
    const tabs = (root: HTMLElement): (string | null)[] =>
      [...root.querySelectorAll(".tab-switch [data-tab]")].map((tab) => tab.getAttribute("data-tab"));
    expect(tabs(withFiles.root)).toEqual(["files", "sessions", "graphs"]);
    shell.dispose();

    const withoutFiles = homeHarness(false);
    shell = withoutFiles.shell;
    expect(tabs(withoutFiles.root)).toEqual(["sessions", "graphs"]);
  });

  it("does not switch on a vertical drag", () => {
    const home = homeHarness(true);
    shell = home.shell;
    swipe(home.root, 100, 100, undefined, 300);
    expect(shownPane(home.root)).toBe("sessions");
    expect(localStorage.getItem(HOME_TAB_KEY)).toBeNull();
  });

  it("switches without opening a session when the swipe starts on its card", async () => {
    const home = homeHarness(true);
    shell = home.shell;
    const { root } = home;
    const card = root.querySelector<HTMLElement>('[data-session="s1"]');
    expect(card).not.toBeNull();
    swipe(root, 300, 100, card!);
    expect(shownPane(root)).toBe("graphs");
    // The click a pointer drag leaves behind is not a tap on the card.
    card!.click();
    expect(opened).toEqual([]);
    // A later tap on the card still opens the session.
    await new Promise((resolve) => setTimeout(resolve, 150));
    root.querySelector<HTMLElement>('[data-tab="sessions"]')?.click();
    root.querySelector<HTMLElement>('[data-session="s1"]')?.click();
    expect(opened).toEqual(["s1"]);
  });

  it("still switches on a tap", () => {
    const home = homeHarness(true);
    shell = home.shell;
    const { root } = home;
    root.querySelector<HTMLButtonElement>('[data-tab="graphs"]')?.click();
    expect(shownPane(root)).toBe("graphs");
    expect(localStorage.getItem(HOME_TAB_KEY)).toBe("graphs");
    root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    expect(shownPane(root)).toBe("files");
  });

  it("keeps each tab's page scroll when the person comes back to it", () => {
    const home = homeHarness(true);
    shell = home.shell;
    const { root } = home;
    let top = 0;
    Object.defineProperty(document.documentElement, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    top = 240;
    swipe(root, 300, 100);
    expect(top).toBe(0);
    top = 90;
    swipe(root, 100, 300);
    expect(top).toBe(240);
  });

  it("never passes a swipe through an open sheet", () => {
    const home = homeHarness(true);
    shell = home.shell;
    const { root } = home;
    const overlay = document.createElement("div");
    overlay.className = "sheet-overlay";
    document.body.appendChild(overlay);
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("sessions");
    overlay.remove();
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("graphs");
  });

  it("stops at Graphs when Files is off", () => {
    const home = homeHarness(false);
    shell = home.shell;
    const { root } = home;
    expect(root.querySelector('[data-tab="files"]')).toBeNull();
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("graphs");
    swipe(root, 300, 100);
    expect(shownPane(root)).toBe("graphs");
  });
});
