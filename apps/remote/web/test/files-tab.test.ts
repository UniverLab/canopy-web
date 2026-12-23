// SPDX-License-Identifier: Apache-2.0
// The Files tab on the home and in the session: three tabs in order,
// the unseen badge clearing when Files shows, uploads from the page,
// and no Files surface for guests or without the shelf.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { HOME_TAB_KEY } from "../src/graph-route.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore, renderSessions } from "../src/sessions.js";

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
  document.body.innerHTML = "";
});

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
  it("shows Sessions, Graphs and Files with the badge on Files", () => {
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shell.showSessions();
    const tabs = [...root.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("data-tab"));
    expect(tabs).toEqual(["sessions", "graphs", "files"]);
    expect(root.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Home");
    expect(root.querySelector<HTMLElement>("#home-files-badge")?.hidden).toBe(true);

    shelf.handleAdded(shelfItem({ file_id: "f1" }));
    const badge = root.querySelector<HTMLElement>("#home-files-badge");
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe("1");
  });

  it("persists the open tab and keeps it across a reload", () => {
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
    const { root, sessions, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shell.showSessions();
    expect(root.querySelector('[data-tab="files"]')).toBeNull();
    const tabs = [...root.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("data-tab"));
    expect(tabs).toEqual(["sessions", "graphs"]);
  });

  it("shows the same grid, sections and viewer as the sheet", () => {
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
  it("orders the panes Session, Graphs, Files and swipes between neighbours", () => {
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shell.showSession("s1", "build");
    try {
      const tabs = [...root.querySelectorAll('.pane-tabs [role="tab"]')].map(
        (tab) => tab.textContent?.replace(/[0-9]/g, "") ?? "",
      );
      expect(tabs).toEqual(["Session", "Graphs", "Files"]);

      swipe(root, 300, 100);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("graphs");
      swipe(root, 300, 100);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("files");
      // The last pane goes no further left.
      swipe(root, 300, 100);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("files");
      swipe(root, 100, 300);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("graphs");
      swipe(root, 100, 300);
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("session");
    } finally {
      shell.dispose();
    }
  });

  it("clears the unseen count when the Files pane shows", () => {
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

  it("keeps the prompt box attach picker while the page is up", () => {
    const { root, sessions, shelf, shell } = filesHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf", "shelf_upload"]);
    shell.showSession("s1", "build");
    try {
      root.querySelector<HTMLElement>("#pane-tab-files")?.click();
      expect(root.querySelector("#files-pane .shelf-page")).not.toBeNull();
      shelf.handleList({ req: null, id: "s1", items: [shelfItem()] });
      const picked: string[] = [];
      shelf.openPick(root, (item) => picked.push(item.file_id));
      // The picker is still the sheet, flat and separate from the page.
      expect(root.querySelector(".shelf-pick")).not.toBeNull();
      root.querySelector<HTMLButtonElement>(".shelf-pick .shelf-cell")?.click();
      expect(picked).toEqual(["f1"]);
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
