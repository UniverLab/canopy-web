// SPDX-License-Identifier: Apache-2.0
// The session menu: the hamburger opens a sheet whose rows mirror the
// store (name, sub, status dot, age), the current session is marked, New
// opens the dialog, Home leaves, choosing a row switches, and Escape or a
// backdrop tap closes with focus back on the hamburger. Switching detaches
// the old session first, through sessionRoute.open.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionMenu } from "../src/session-menu.js";
import { SessionRoute } from "../src/session-route.js";
import type { SessionItem } from "../src/protocol.js";
import type { TerminalFactory } from "../src/terminal.js";

const NOW = 1793100000_000;

function item(overrides: Partial<SessionItem> = {}): SessionItem {
  return {
    id: "s1",
    name: "build",
    cli: "muse",
    model: "spark",
    workdir: "/home/u/proj",
    status: "running",
    kind: "agent",
    lastOutputAt: NOW - 12_000,
    ...overrides,
  };
}

function setup(items: SessionItem[], currentId: string | null = "s1") {
  document.body.innerHTML = "";
  const root = document.createElement("div");
  root.innerHTML = `<button type="button" id="session-menu">menu</button>`;
  document.body.appendChild(root);
  const opened: string[] = [];
  let left = 0;
  let news = 0;
  const menu = new SessionMenu(
    { list: () => items },
    {
      onOpenSession: (id) => opened.push(id),
      onLeaveSession: () => {
        left += 1;
      },
      onNew: () => {
        news += 1;
      },
    },
  );
  menu.attach(root, currentId);
  const calls = { opened, left: () => left, news: () => news };
  return { root, menu, calls };
}

function openMenu(root: HTMLElement): void {
  root.querySelector<HTMLButtonElement>("#session-menu")?.click();
  expect(root.querySelector('[data-sheet="session-menu"]')).not.toBeNull();
}

describe("SessionMenu", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("lists every session with the sessions list's own data", () => {
    const { root } = setup([
      item(),
      item({ id: "s2", name: "docs", kind: "terminal", status: "exited", lastOutputAt: null }),
    ]);
    openMenu(root);
    const rows = [...root.querySelectorAll<HTMLButtonElement>("[data-session]")];
    expect(rows.map((row) => row.getAttribute("data-session"))).toEqual(["s1", "s2"]);
    expect(rows[0]?.querySelector(".session-name")?.textContent).toBe("build");
    expect(rows[0]?.querySelector(".session-sub")?.textContent).toBe("muse · spark · proj");
    expect(rows[0]?.querySelector(".dot-run")).not.toBeNull();
    expect(rows[0]?.querySelector(".session-age")?.textContent).toBe("last output 12s ago");
    expect(rows[1]?.querySelector(".dot-dead")).not.toBeNull();
    expect(rows[1]?.querySelector(".session-age")?.textContent).toBe("no output yet");
  });

  it("marks the current session and no other row", () => {
    const { root } = setup([item(), item({ id: "s2", name: "docs" })], "s2");
    openMenu(root);
    expect(root.querySelector('[data-session="s2"]')?.getAttribute("aria-current")).toBe("true");
    expect(root.querySelector('[data-session="s1"]')?.hasAttribute("aria-current")).toBe(false);
  });

  it("says when the host has no sessions, keeping New and Home", () => {
    const { root } = setup([]);
    openMenu(root);
    expect(root.querySelector(".empty")?.textContent).toContain("No sessions");
    expect(root.querySelector("#session-menu-new")).not.toBeNull();
    expect(root.querySelector("#session-menu-home")).not.toBeNull();
  });

  it("choosing a session switches through the router and closes", () => {
    const { root, menu, calls } = setup([item(), item({ id: "s2", name: "docs" })]);
    openMenu(root);
    root.querySelector<HTMLButtonElement>('[data-session="s2"]')?.click();
    expect(calls.opened).toEqual(["s2"]);
    expect(menu.isOpen).toBe(false);
    expect(root.querySelector('[data-sheet="session-menu"]')).toBeNull();
  });

  it("choosing the current session still switches (a repaint, never a reload)", () => {
    const { calls, root } = setup([item()]);
    openMenu(root);
    root.querySelector<HTMLButtonElement>('[data-session="s1"]')?.click();
    expect(calls.opened).toEqual(["s1"]);
  });

  it("opens the New dialog from the New entry and closes", () => {
    const { root, menu, calls } = setup([item()]);
    openMenu(root);
    root.querySelector<HTMLButtonElement>("#session-menu-new")?.click();
    expect(calls.news()).toBe(1);
    expect(calls.opened).toEqual([]);
    expect(menu.isOpen).toBe(false);
  });

  it("returns Home from the Home entry and closes", () => {
    const { root, menu, calls } = setup([item()]);
    openMenu(root);
    root.querySelector<HTMLButtonElement>("#session-menu-home")?.click();
    expect(calls.left()).toBe(1);
    expect(calls.opened).toEqual([]);
    expect(menu.isOpen).toBe(false);
  });

  it("closes on Escape with focus back on the hamburger", () => {
    const { root, menu } = setup([item()]);
    const hamburger = root.querySelector<HTMLElement>("#session-menu");
    hamburger?.focus();
    openMenu(root);
    const panel = root.querySelector(".sheet");
    expect(root.ownerDocument.activeElement).toBe(panel);
    panel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu.isOpen).toBe(false);
    expect(root.ownerDocument.activeElement).toBe(hamburger);
  });

  it("closes on a backdrop tap", () => {
    const { root, menu } = setup([item()]);
    openMenu(root);
    const overlay = root.querySelector<HTMLElement>('[data-sheet="session-menu"]');
    expect(overlay).not.toBeNull();
    overlay?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.isOpen).toBe(false);
    expect(root.querySelector('[data-sheet="session-menu"]')).toBeNull();
  });

  it("keeps the sheet open on a tap inside the panel", () => {
    const { root, menu } = setup([item()]);
    openMenu(root);
    root.querySelector<HTMLElement>(".sheet")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(menu.isOpen).toBe(true);
    expect(root.querySelector('[data-sheet="session-menu"]')).not.toBeNull();
  });

  it("binds only one click listener when attached repeatedly to the same button", () => {
    const { root, menu } = setup([item(), item({ id: "s2", name: "docs" })]);
    const openSpy = vi.spyOn(menu, "open");
    menu.attach(root, "s1");
    menu.attach(root, "s2");
    root.querySelector<HTMLButtonElement>("#session-menu")?.click();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[data-session="s2"]')?.getAttribute("aria-current")).toBe("true");
  });
});

describe("switching sessions detaches the old one first", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("sessionRoute.open detaches before the new render attaches", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const attached: string[] = [];
    const detached: string[] = [];
    const factory = (() => {
      throw new Error("no terminal in this test");
    }) as unknown as TerminalFactory;
    const route = new SessionRoute(
      root,
      { terminalFactory: factory, shelf: null },
      {
        onKeyPress: () => {},
        onTerminalInput: () => {},
        onControlSize: () => {},
        onReleaseSize: () => {},
        onKill: () => false,
        onLeaveSession: () => {},
        onAttach: (id) => attached.push(id),
        onDetach: (id) => detached.push(id),
      },
      {
        header: () => "",
        banner: () => "",
        wireBanner: () => {},
        route: () => "session",
        openBuilder: () => {},
        openCopy: () => {},
      },
    );
    route.open("s1", "build");
    route.render();
    await vi.runAllTimersAsync();
    expect(attached).toEqual(["s1"]);
    route.open("s2", "docs");
    expect(detached).toEqual(["s1"]);
    route.render();
    await vi.runAllTimersAsync();
    expect(attached).toEqual(["s1", "s2"]);
    route.dispose();
  });
});
