// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { renderRail } from "../src/session-rail.js";
import type { SessionItem } from "../src/protocol.js";
import {
  guestRailChoiceStored,
  isWidePanel,
  readGuestRailCollapsed,
  readRailCollapsed,
  writeGuestRailCollapsed,
  writeRailCollapsed,
} from "../src/terminal-prefs.js";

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

function render(
  items: SessionItem[],
  openId: string | null,
  options?: { collapsed?: boolean; guest?: boolean },
): { root: HTMLElement; seen: { opened: string[]; news: number; homes: number; toggles: boolean[] } } {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const seen = { opened: [] as string[], news: 0, homes: 0, toggles: [] as boolean[] };
  renderRail(root, items, openId, {
    collapsed: options?.collapsed ?? false,
    guest: options?.guest ?? false,
    onOpen: (id) => seen.opened.push(id),
    onNew: () => {
      seen.news += 1;
    },
    onHome: () => {
      seen.homes += 1;
    },
    onToggle: (next) => seen.toggles.push(next),
  });
  return { root, seen };
}

describe("renderRail", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    globalThis.localStorage?.clear();
  });

  it("lists sessions flat in name order with no groups", () => {
    const { root } = render(
      [
        item({ id: "t2", name: "zeta", kind: "terminal" }),
        item({ id: "a2", name: "docs", kind: "agent" }),
        item({ id: "t1", name: "alpha", kind: "terminal" }),
        item({ id: "a1", name: "build", kind: "agent" }),
      ],
      null,
    );
    expect(root.querySelectorAll(".session-group")).toHaveLength(0);
    expect(root.querySelectorAll(".rail-list")).toHaveLength(1);
    const rows = [...root.querySelectorAll<HTMLElement>(".rail-list .rail-row")].map(
      (el) => el.getAttribute("data-session") ?? el.textContent,
    );
    // New session and Home ride the same flat list first, then the
    // sessions in name order across kinds.
    expect(rows).toEqual(["New session", "⌂Home", "t1", "a1", "a2", "t2"]);
  });

  it("renders one-line rows with no kind icon or second line", () => {
    const { root } = render([item({ id: "a1", name: "build", workdir: "/home/u/proj" })], null);
    const row = root.querySelector<HTMLElement>('.rail-row[data-session="a1"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector(".session-kind")).toBeNull();
    expect(row?.querySelector(".session-main")).toBeNull();
    // Dot, name and age on one line; the folder rides the same line dimmed.
    expect(row?.querySelector(".dot-run")).not.toBeNull();
    expect(row?.querySelector(".session-name")?.childNodes[0]?.textContent?.trim()).toBe("build");
    expect(row?.querySelector(".session-sub")?.textContent).toBe("proj");
    expect(row?.querySelector(".session-age")).not.toBeNull();
  });

  it("marks the open session and opens a row on click", () => {
    const rows = render(
      [item({ id: "a1", name: "build" }), item({ id: "a2", name: "docs" })],
      "a2",
    );
    const current = rows.root.querySelectorAll('.rail-row[aria-current="true"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("data-session")).toBe("a2");
    rows.root.querySelector<HTMLElement>('[data-session="a1"]')?.click();
    expect(rows.seen.opened).toEqual(["a1"]);
  });

  it("rows are keyboard-native buttons with a visible focus", () => {
    const { root } = render([item()], null);
    for (const el of root.querySelectorAll(".rail-row, .rail-toggle")) {
      expect(el.tagName).toBe("BUTTON");
      expect((el as HTMLButtonElement).type).toBe("button");
    }
    expect(root.querySelector(".rail-toggle")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows New session and Home as icon rows for the owner", () => {
    const { root, seen } = render([item()], null);
    const make = root.querySelector<HTMLElement>("#rail-new");
    expect(make).not.toBeNull();
    expect(make?.classList.contains("rail-row")).toBe(true);
    expect(make?.textContent).toContain("New session");
    make?.click();
    expect(seen.news).toBe(1);
    const home = root.querySelector<HTMLElement>("[data-rail-home]");
    expect(home?.classList.contains("rail-row")).toBe(true);
    home?.click();
    expect(seen.homes).toBe(1);
  });

  it("hides New session for a guest but keeps a way home", () => {
    const { root, seen } = render([item()], null, { guest: true });
    expect(root.querySelector("#rail-new")).toBeNull();
    const back = root.querySelector<HTMLElement>("[data-rail-home]");
    const home = root.querySelector<HTMLElement>("[data-rail-sessions]");
    expect(back?.classList.contains("rail-row")).toBe(true);
    expect(back?.textContent).toContain("Back");
    expect(home?.classList.contains("rail-row")).toBe(true);
    expect(home?.textContent).toContain("Home");
    back?.click();
    expect(seen.homes).toBe(1);
  });

  it("collapsed renders only the toggle, and the toggle reopens", () => {
    const { root, seen } = render([item(), item({ id: "a2", name: "docs" })], null, {
      collapsed: true,
    });
    expect(root.querySelector(".rail-toggle")?.getAttribute("aria-expanded")).toBe("false");
    expect(root.querySelectorAll(".rail-row")).toHaveLength(0);
    expect(root.querySelector("#rail-new")).toBeNull();
    root.querySelector<HTMLElement>(".rail-toggle")?.click();
    expect(seen.toggles).toEqual([false]);
  });

  it("remembers the collapsed choice per browser, owner and guest apart", () => {
    expect(readRailCollapsed()).toBe(false);
    expect(readGuestRailCollapsed()).toBe(false);
    expect(guestRailChoiceStored()).toBe(false);
    writeRailCollapsed(true);
    expect(readRailCollapsed()).toBe(true);
    expect(readGuestRailCollapsed()).toBe(false);
    writeGuestRailCollapsed(true);
    expect(readGuestRailCollapsed()).toBe(true);
    expect(guestRailChoiceStored()).toBe(true);
    writeRailCollapsed(false);
    expect(readRailCollapsed()).toBe(false);
  });

  it("matches a min-width 1280 px fine pointer for the wide panel", () => {
    const realMatchMedia = globalThis.matchMedia;
    const seen: string[] = [];
    globalThis.matchMedia = ((query: string) => {
      seen.push(query);
      return { matches: query.includes("1280") };
    }) as unknown as typeof globalThis.matchMedia;
    try {
      expect(isWidePanel()).toBe(true);
      expect(seen).toEqual(["(min-width: 1280px) and (pointer: fine)"]);
    } finally {
      globalThis.matchMedia = realMatchMedia;
    }
    expect(isWidePanel()).toBe(false);
  });
});
