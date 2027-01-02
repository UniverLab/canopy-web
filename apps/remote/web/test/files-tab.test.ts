// SPDX-License-Identifier: Apache-2.0
// The Files tab on the home and in the session: four tabs in order,
// the unseen badge clearing when Files shows, uploads from the page,
// and no Files surface for guests or without the shelf.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { loadDesktop } from "../src/desktop-lazy.js";
import { HOME_TAB_KEY } from "../src/graph-route.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore, renderSessions } from "../src/sessions.js";
import { placeBarTools } from "../src/session-bar.js";
import { stepDesktopFontSize } from "../src/term-controls.js";
import {
  DESKTOP_FONT_KEY,
  readDesktopFontSize,
  writeDesktopFontSize,
} from "../src/terminal-prefs.js";

const CALLBACKS: ShellCallbacks = {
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

interface FilesHarness {
  root: HTMLDivElement;
  sessions: SessionStore;
  shelf: ShelfController;
  shell: Shell;
  sent: string[];
}

function filesHarness(): FilesHarness {
  localStorage.removeItem(HOME_TAB_KEY);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sessions = new SessionStore();
  const sent: string[] = [];
  const shelf = new ShelfController({
    send: (data) => {
      sent.push(data);
      return true;
    },
    sessions,
  });
  const shell = createShell(root, sessions, CALLBACKS, { shelf });
  return { root, sessions, shelf, shell, sent };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/**
 * The swipe panes are the phone layout. The test window reports a wide
 * viewport with a fine pointer, which would dock Files and Graphs in the
 * computer panel beside the terminal instead of switching panes.
 */
function stubPhoneLayout(): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string) => ({
      matches: query === "(pointer: fine)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  );
}

/** A mouse swipe across the panes: pointer events drive the same path. */
function swipe(root: HTMLElement, fromX: number, toX: number): void {
  const panes = root.querySelector<HTMLElement>(".swipe-panes");
  expect(panes).not.toBeNull();
  const target = root.querySelector<HTMLElement>("#pane-graphs-list") ?? panes!;
  const down = new MouseEvent("pointerdown", { bubbles: true, clientX: fromX, clientY: 200 });
  const move = new MouseEvent("pointermove", { bubbles: true, clientX: toX, clientY: 200 });
  const up = new MouseEvent("pointerup", { bubbles: true, clientX: toX, clientY: 200 });
  target.dispatchEvent(down);
  target.dispatchEvent(move);
  target.dispatchEvent(up);
}

describe("home files tab", () => {
  it("shows Files, Sessions and Graphs with the badge on Files", () => {
    stubPhoneLayout();
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shell.showSessions();
    const tabs = [...root.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("data-tab"));
    expect(tabs).toEqual(["files", "sessions", "graphs"]);
    expect(root.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Home");
    expect(root.querySelector<HTMLElement>("#home-files-badge")?.hidden).toBe(true);

    shelf.handleAdded(shelfItem({ file_id: "f1" }));
    const badge = root.querySelector<HTMLElement>("#home-files-badge");
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe("1");
  });

  it("persists the open tab and keeps it across a reload", () => {
    stubPhoneLayout();
    const first = filesHarness();
    first.sessions.replace([session("s1", "build")]);
    first.shelf.handleHello(["shelf"]);
    first.shell.showSessions();
    first.root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    expect(localStorage.getItem(HOME_TAB_KEY)).toBe("files");
    expect(first.root.querySelector(".shelf-page")).not.toBeNull();
    first.shell.dispose();
    document.body.innerHTML = "";

    // A reload reads the stored tab and lands back on the Files page.
    const stored = localStorage.getItem(HOME_TAB_KEY);
    expect(stored).toBe("files");
    const root = document.createElement("div");
    document.body.appendChild(root);
    const sessions = new SessionStore();
    const shelf = new ShelfController({ send: () => true, sessions });
    const shell = createShell(root, sessions, CALLBACKS, { shelf });
    try {
      sessions.replace([session("s1", "build")]);
      shelf.handleHello(["shelf"]);
      shell.showSessions();
      expect(root.querySelector('[data-tab="files"]')?.getAttribute("aria-selected")).toBe("true");
      expect(root.querySelector(".shelf-page")).not.toBeNull();
    } finally {
      shell.dispose();
      localStorage.removeItem(HOME_TAB_KEY);
    }
  });

  it("hides the Files tab without the shelf", () => {
    stubPhoneLayout();
    const { root, sessions, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shell.showSessions();
    expect(root.querySelector('[data-tab="files"]')).toBeNull();
    const tabs = [...root.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("data-tab"));
    expect(tabs).toEqual(["sessions", "graphs"]);
  });

  it("shows the same grid, sections and viewer as the sheet", () => {
    stubPhoneLayout();
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [
        shelfItem({ file_id: "old", name: "old.png" }),
        shelfItem({ file_id: "new", name: "new.png", origin: "device" }),
      ],
    });
    shell.showSessions();
    root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    // Yours/agent sections, oldest first — the sheet's own shape.
    expect(
      [...root.querySelectorAll(".shelf-section-title")].map((el) => el.textContent),
    ).toEqual(["From agent", "Yours"]);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(2);
    // The viewer opens from a page cell.
    root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
  });

  it("uploads from the Files page targeting the host shelf", async () => {
    stubPhoneLayout();
    const { root, sessions, shelf, shell, sent } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf", "shelf_upload"]);
    shell.showSessions();
    root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    const upload = root.querySelector<HTMLButtonElement>(".shelf-upload");
    expect(upload?.hidden).toBe(false);
    expect(root.querySelector("#upload-tray")).not.toBeNull();

    // The file dialog is the browser's: drive the same change event.
    const input = root.querySelector<HTMLInputElement>('.shelf-page input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input?.dispatchEvent(new Event("change", { bubbles: true }));
    // Wait for the frame itself, not a fixed number of turns: a loaded runner is slow.
    await vi.waitFor(
      () => {
        const sentBegin = sent.some((line) => (JSON.parse(line) as { t: string }).t === "shelf_put_begin");
        if (!sentBegin) throw new Error("no shelf_put_begin frame was sent after the file input changed");
      },
      { timeout: 5000 },
    );
    const begin = sent.map((line) => JSON.parse(line) as { t: string }).find((frame) => frame.t === "shelf_put_begin");
    expect(begin).toBeDefined();
    // Progress renders in the page's own tray.
    expect(root.querySelectorAll(".upload-item").length).toBeGreaterThan(0);
  });
});

describe("session files pane", () => {
  it("orders the panes Files, Session, Graphs and swipes between neighbours", () => {
    stubPhoneLayout();
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shell.showSession("s1", "build");
    try {
      const tabs = [...root.querySelectorAll('.pane-tabs [role="tab"]')].map(
        (tab) => tab.textContent?.replace(/[0-9]/g, "") ?? "",
      );
      expect(tabs).toEqual(["Files", "Session", "Graphs", "Web"]);

      // Session is the middle pane: a left swipe reaches Graphs.
      swipe(root, 300, 100);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("graphs");
      // The last pane goes no further left.
      swipe(root, 300, 100);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("graphs");
      swipe(root, 100, 300);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("session");
      swipe(root, 100, 300);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("files");
      // The first pane goes no further right.
      swipe(root, 100, 300);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("files");
    } finally {
      shell.dispose();
    }
  });

  it("clears the unseen count when the Files pane shows", () => {
    stubPhoneLayout();
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shell.showSession("s1", "build");
    try {
      shelf.handleAdded(shelfItem({ file_id: "f1" }));
      const badge = (): HTMLElement | null => root.querySelector<HTMLElement>("#pane-files-badge");
      expect(badge()?.hidden).toBe(false);
      expect(badge()?.textContent).toBe("1");
      root.querySelector<HTMLElement>("#pane-tab-files")?.click();
      expect(shelf.unseenTotal()).toBe(0);
      expect(badge()?.hidden).toBe(true);
      expect(root.querySelectorAll("#files-pane .shelf-cell")).toHaveLength(1);
    } finally {
      shell.dispose();
    }
  });

  it("has no swipe edge and no session Files button", () => {
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shell.showSession("s1", "build");
    try {
      expect(root.querySelector("#swipe-edge")).toBeNull();
      expect(root.querySelector("#session-files")).toBeNull();
      expect(root.querySelector("#host-shelf-row")).toBeNull();
      expect(root.querySelector(".session-chrome")).not.toBeNull();
    } finally {
      shell.dispose();
    }
  });
});

describe("computer session bar", () => {
  const DESKTOP_QUERY = "(min-width: 1024px) and (pointer: fine)";

  function stubDesktopLayout(): void {
    vi.stubGlobal(
      "matchMedia",
      (query: string) => ({
        matches: query === DESKTOP_QUERY || query === "(pointer: fine)",
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    );
  }

  async function openDesktopSession(): Promise<FilesHarness> {
    stubDesktopLayout();
    const harness = filesHarness();
    harness.sessions.replace([session("s1", "build")]);
    harness.shelf.handleHello(["shelf"]);
    harness.shell.showSession("s1", "build");
    await loadDesktop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return harness;
  }

  it("shows the name, the tabs in bar order and the font readout", async () => {
    const { root, shell } = await openDesktopSession();
    try {
      const bar = root.querySelector<HTMLElement>("#session-bar");
      expect(bar).not.toBeNull();
      expect(bar?.querySelector("#bar-session-name")?.textContent).toBe("build");
      const tabs = [...(bar?.querySelectorAll(".bar-tabs button") ?? [])].map(
        (tab) => tab.id,
      );
      expect(tabs).toEqual(["bar-tab-session", "bar-tab-files", "bar-tab-graphs", "bar-tab-web"]);
      expect(bar?.querySelector("#bar-tab-web")?.hasAttribute("hidden")).toBe(true);
      // The Session tab opens selected: the accent underline's tab.
      expect(bar?.querySelector("#bar-tab-session")?.getAttribute("aria-selected")).toBe("true");
      expect(bar?.querySelector("#bar-tab-files")?.getAttribute("aria-selected")).toBe("false");
      // The phone row and the key buttons stay in the DOM but leave the
      // computer layout: the bar carries the session instead.
      expect(root.querySelector(".session-chrome")).not.toBeNull();
      // Zoom out, the readout, zoom in and the menu ride the bar's tools.
      const tools = [...(bar?.querySelectorAll(".bar-tools > button, .bar-tools > span") ?? [])].map(
        (el) => el.id,
      );
      expect(tools[0]).toBe("term-zoom-out");
      expect(tools).toContain("bar-font-px");
      expect(tools).toContain("term-zoom-in");
      expect(tools[tools.length - 1]).toBe("bar-menu");
      expect(bar?.querySelector("#bar-font-px")?.textContent).toMatch(/\d+ px/);
    } finally {
      shell.dispose();
    }
  });

  it("steps the desktop font by one pixel and remembers it", () => {
    stubDesktopLayout();
    try {
      writeDesktopFontSize(14);
      expect(stepDesktopFontSize(1)).toBe(15);
      expect(readDesktopFontSize()).toBe(15);
      expect(stepDesktopFontSize(-1)).toBe(14);
      writeDesktopFontSize(28);
      expect(stepDesktopFontSize(1)).toBe(28);
      writeDesktopFontSize(9);
      expect(stepDesktopFontSize(-5)).toBe(9);
    } finally {
      localStorage.removeItem(DESKTOP_FONT_KEY);
    }
  });

  it("opens Files in the panel with no second send or trash per row", async () => {
    const { root, shelf, shell } = await openDesktopSession();
    try {
      const items = Array.from({ length: 20 }, (_, index) =>
        shelfItem({
          file_id: `long-${index}`,
          name: `a-very-long-file-name-that-keeps-going-${String(index).padStart(2, "0")}-notes.txt`,
        }),
      );
      shelf.handleList({ req: null, id: "s1", items });
      const pane = root.querySelector<HTMLElement>("#term-pane");
      const before = pane?.getBoundingClientRect().toJSON();
      root.querySelector<HTMLElement>("#bar-tab-files")?.click();
      const panel = root.querySelector<HTMLElement>("#side-panel");
      expect(panel?.hidden).toBe(false);
      const body = root.querySelector<HTMLElement>("#side-panel-body");
      expect(body).not.toBeNull();
      // The panel's own header names the list with its close at the right.
      expect(panel?.querySelector("#side-panel-title")?.textContent).toBe("Files");
      expect(panel?.querySelector("#side-panel-close")).not.toBeNull();
      const rows = [...(body?.querySelectorAll(".shelf-item") ?? [])];
      expect(rows).toHaveLength(20);
      for (const row of rows) {
        // One send and one trash per row, never a second set of them.
        expect(row.querySelectorAll("button.shelf-send")).toHaveLength(1);
        expect(row.querySelectorAll(".shelf-del")).toHaveLength(1);
      }
      // Long names arrive whole: the stylesheet cuts them, not the markup.
      const names = rows.map((row) => row.querySelector(".shelf-cell")?.textContent ?? "");
      expect(names[0]?.length).toBeGreaterThan(40);
      expect(
        names.some((name) => name.includes("a-very-long-file-name-that-keeps-going-19-notes.txt")),
      ).toBe(true);
      // The list lands in the panel's body while the terminal keeps its box.
      expect(body?.querySelectorAll(".shelf-item").length).toBe(20);
      expect(pane?.getBoundingClientRect().toJSON()).toEqual(before);
      // Back to the terminal closes the panel again.
      root.querySelector<HTMLElement>("#bar-tab-session")?.click();
      expect(root.querySelector<HTMLElement>("#side-panel")?.hidden).toBe(true);
      expect(pane?.getBoundingClientRect().toJSON()).toEqual(before);
    } finally {
      shell.dispose();
    }
  });

  it("keeps tool focus on repaint, closes menu on Web tab and drops its listener when detached", async () => {
    const { root, shell } = await openDesktopSession();
    try {
      const bar = root.querySelector<HTMLElement>("#session-bar");
      const zoomIn = bar?.querySelector<HTMLButtonElement>("#term-zoom-in");
      const menuButton = bar?.querySelector<HTMLButtonElement>("#bar-menu");
      const menuList = bar?.querySelector<HTMLElement>("#bar-menu-list");
      const webTab = bar?.querySelector<HTMLButtonElement>("#bar-tab-web");
      expect(bar).not.toBeNull();
      expect(zoomIn).not.toBeNull();
      expect(menuButton).not.toBeNull();
      expect(menuList).not.toBeNull();
      expect(webTab).not.toBeNull();
      // Calling placeBarTools again when already ordered keeps focus.
      zoomIn?.focus();
      expect(document.activeElement).toBe(zoomIn);
      if (bar) {
        placeBarTools(bar, root);
      }
      expect(document.activeElement).toBe(zoomIn);
      // Opening the menu and clicking the Web tab closes the menu.
      menuButton?.click();
      expect(menuList?.hidden).toBe(false);
      expect(menuButton?.getAttribute("aria-expanded")).toBe("true");
      webTab?.click();
      expect(menuList?.hidden).toBe(true);
      expect(menuButton?.getAttribute("aria-expanded")).toBe("false");
      // Detaching the bar lets the document click listener remove itself.
      const removeSpy = vi.spyOn(document, "removeEventListener");
      bar?.remove();
      document.body.click();
      expect(removeSpy).toHaveBeenCalledWith("click", expect.any(Function));
      removeSpy.mockRestore();
    } finally {
      shell.dispose();
    }
  });
});

describe("guests see no files", () => {
  it("renders the shared list with no Files affordance", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(
      root,
      [session("s1", "build")],
      Date.now(),
      { onOpen: () => {}, onNew: () => {} },
      undefined,
      true,
      true,
    );
    expect(root.querySelector('[data-tab="files"]')).toBeNull();
    expect(root.querySelector("#host-shelf-row")).toBeNull();
    expect(root.querySelector("#pane-tab-files")).toBeNull();
  });
});
