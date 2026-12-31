// SPDX-License-Identifier: Apache-2.0
// The shelf delete, union leftovers and Files-pane rules: everything behind
// the shelf_delete request and the Files tab, gated on hello.features "shelf".

import { afterEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SHELF_VIEW_KEY, ShelfSheet } from "../src/shelf.js";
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

interface ShellHarness {
  root: HTMLDivElement;
  sessions: SessionStore;
  shelf: ShelfController;
  shell: Shell;
  sent: string[];
}

/** Every viewer a test opens: each is closed in afterEach, before the body empties. */
const owned: { close(): void }[] = [];

function shellHarness(lruBytes?: number): ShellHarness {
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
    lruBytes,
  });
  owned.push(shelf);
  const shell = createShell(root, sessions, CALLBACKS, { shelf });
  return { root, sessions, shelf, shell, sent };
}

afterEach(() => {
  for (const item of owned.splice(0)) {
    item.close();
  }
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("shelf delete", () => {
  /** The delete requests the browser sent, oldest first. */
  const deleteReqs = (sent: string[]): { req: string; file_id: string }[] =>
    sent
      .map((line) => JSON.parse(line) as { t: string; req: string; file_id: string })
      .filter((frame) => frame.t === "shelf_delete");

  const cellCross = (root: HTMLElement, fileId: string): HTMLButtonElement | null =>
    root.querySelector<HTMLButtonElement>(`.shelf-delete[data-file-id="${fileId}"]`);

  it("deletes from the viewer button, closing on the ok and removed on the push", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();

    const button = document.querySelector<HTMLButtonElement>("#shelf-delete");
    expect(button?.querySelector("svg")).not.toBeNull();
    expect(button?.querySelector(".btn-label")?.textContent).toBe("Delete");
    button?.click();
    // Immediate, no confirm: the frame carries the viewed file.
    expect(deleteReqs(sent)).toHaveLength(1);
    expect(deleteReqs(sent)[0]?.file_id).toBe("f1");
    expect(button?.disabled).toBe(true);

    // The ok settles the file: the viewer closes and the list says so.
    // The push still does the removing, and somebody else's ok is not this delete.
    expect(shelf.handleOk("r-unknown")).toBe(false);
    expect(shelf.handleOk(deleteReqs(sent)[0]?.req ?? "")).toBe(true);
    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(document.querySelector("#shelf-delete-notice")?.textContent).toBe("Deleted gradient.png");
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(1);

    shelf.handleRemoved("f1");
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    expect(document.querySelector("#shelf-viewer")).toBeNull();
  });

  it("deletes from the cell × without touching the other cells", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [shelfItem({ file_id: "f1" }), shelfItem({ file_id: "f2", name: "second.png" })],
    });
    expect(root.querySelectorAll(".shelf-delete")).toHaveLength(2);
    const cross = cellCross(root, "f1");
    expect(cross?.querySelector("svg")).not.toBeNull();
    // The trash can, not the backspace arrow: Trash2's lid bar.
    expect(cross?.innerHTML).toContain("M3 6h18");
    expect(cross?.innerHTML).not.toContain("m12 9 6 6");
    expect(cross?.textContent).not.toContain("×");
    expect(cross?.getAttribute("aria-label")).toBe("Delete gradient.png");

    cross?.click();
    expect(deleteReqs(sent)).toHaveLength(1);
    expect(deleteReqs(sent)[0]?.file_id).toBe("f1");
    expect(cellCross(root, "f1")?.disabled).toBe(true);
    expect(cellCross(root, "f2")?.disabled).toBe(false);

    // While the first is in flight a repeat sends nothing new.
    shelf.deleteFile(shelfItem({ file_id: "f1" }));
    expect(deleteReqs(sent)).toHaveLength(1);

    // The ok re-enables; only the push removes, and only that file.
    expect(shelf.handleOk(deleteReqs(sent)[0]?.req ?? "")).toBe(true);
    expect(cellCross(root, "f1")?.disabled).toBe(false);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(2);
    shelf.handleRemoved("f1");
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(1);
    expect(root.querySelector('.shelf-cell[title="second.png"]')).not.toBeNull();
  });

  it("treats not_found as removed, with no error line", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    cellCross(root, "f1")?.click();
    const req = deleteReqs(sent)[0]?.req ?? "";

    expect(shelf.handleError({ req, code: "not_found", message: "no shelf file 'f1'" })).toBe(true);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    expect(root.querySelector<HTMLElement>("#shelf-delete-error")?.hidden).toBe(true);
  });

  it("shows one inline line when a delete fails, and the file stays", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    const line = () => root.querySelector<HTMLElement>("#shelf-delete-error");
    expect(line()?.hidden).toBe(true);

    cellCross(root, "f1")?.click();
    expect(shelf.handleError({ req: deleteReqs(sent)[0]?.req ?? "", code: "internal", message: "x" })).toBe(
      true,
    );
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(1);
    expect(line()?.hidden).toBe(false);
    expect(line()?.textContent).toBe("Couldn't delete gradient.png");
    expect(cellCross(root, "f1")?.disabled).toBe(false);

    // A fresh attempt clears the line; its failure repaints the one line.
    cellCross(root, "f1")?.click();
    expect(line()?.hidden).toBe(true);
    expect(shelf.handleError({ req: deleteReqs(sent)[1]?.req ?? "", code: "internal", message: "x" })).toBe(
      true,
    );
    expect(root.querySelectorAll("#shelf-delete-error")).toHaveLength(1);
    expect(line()?.textContent).toBe("Couldn't delete gradient.png");
  });

  it("renders a hostile file name as text in the error line", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    const name = `<img src="x" onerror="alert(1)">.png`;
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1", name })] });
    cellCross(root, "f1")?.click();
    expect(shelf.handleError({ req: deleteReqs(sent)[0]?.req ?? "", code: "internal", message: "x" })).toBe(
      true,
    );
    const line = root.querySelector<HTMLElement>("#shelf-delete-error");
    expect(line?.textContent).toBe(`Couldn't delete ${name}`);
    expect(line?.querySelector("img")).toBeNull();
  });

  it("offers no delete control when the feature is off", () => {
    const { root, shelf } = shellHarness();
    shelf.handleHello([]);
    shelf.open(root);
    expect(root.querySelector('[data-sheet="shelf"]')).toBeNull();
    expect(root.querySelector(".shelf-delete")).toBeNull();

    // A sheet built without the feature renders no delete control and no viewer button.
    const sheet = new ShelfSheet({
      items: () => [shelfItem()],
      ensure: () => {},
      requestAll: () => {},
      markSeen: () => {},
      blobUrl: () => null,
      blob: () => null,
      isYours: () => false,
      onDelete: null,
      canSend: () => false,
      onSend: null,
      onClosed: () => {},
    });
    owned.push(sheet);
    sheet.open(root);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(1);
    expect(root.querySelector(".shelf-delete")).toBeNull();
    root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
    expect(document.querySelector("#shelf-delete")).toBeNull();
    sheet.close();
  });

  it("ends the delete on a push that lands ahead of its ok", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    cellCross(root, "f1")?.click();
    const req = deleteReqs(sent)[0]?.req ?? "";

    // The broadcast lands first: the file leaves at once, with no error.
    shelf.handleRemoved("f1");
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    expect(root.querySelector<HTMLElement>("#shelf-delete-error")?.hidden).toBe(true);

    // The late ok is still the delete's own answer: swallowed, never a dialog.
    expect(shelf.handleOk(req)).toBe(true);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    expect(root.querySelector<HTMLElement>("#shelf-delete-error")?.hidden).toBe(true);
  });

  it("swallows a late error after its push removed the file", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [shelfItem({ file_id: "f1" }), shelfItem({ file_id: "f2", name: "second.png" })],
    });
    cellCross(root, "f1")?.click();
    cellCross(root, "f2")?.click();
    const [first, second] = deleteReqs(sent);
    // An eviction racing both deletes takes the files first.
    shelf.handleRemoved("f1");
    shelf.handleRemoved("f2");
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);

    // Already gone host-side either way: no error line, never a dialog.
    expect(
      shelf.handleError({ req: first?.req ?? "", code: "not_found", message: "no shelf file 'f1'" }),
    ).toBe(true);
    expect(
      shelf.handleError({ req: second?.req ?? "", code: "internal", message: "x" }),
    ).toBe(true);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    expect(root.querySelector<HTMLElement>("#shelf-delete-error")?.hidden).toBe(true);
  });

  it("re-asks for a pending download after a reconnect", () => {
    const { root, sessions, shelf, sent } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    shelf.open(root);
    const gets = (): string[] =>
      sent
        .filter((line) => (JSON.parse(line) as { t: string }).t === "shelf_get")
        .map((line) => (JSON.parse(line) as { file_id: string }).file_id);
    expect(gets()).toEqual(["f1"]);
    // The reconnect drops every in-flight request; the wanted file goes
    // out again instead of stalling with nothing in flight.
    shelf.handleHello(["shelf"]);
    expect(gets()).toEqual(["f1", "f1"]);
  });

  it("excludes terminal-kind shelves from the union", () => {
    const { root, sessions, shelf } = shellHarness();
    sessions.replace([
      session("s1", "build"),
      { ...session("t1", "shell"), kind: "terminal", cli: "", model: "" },
    ]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    shelf.handleList({
      req: null,
      id: "t1",
      items: [shelfItem({ file_id: "t-note", session_id: "t1", name: "terminal-note.txt" })],
    });
    shelf.open(root);
    const titles = [...root.querySelectorAll(".shelf-cell")].map((cell) =>
      cell.getAttribute("title"),
    );
    expect(titles).toEqual(["gradient.png"]);
  });

  it("fetches small files eagerly and leaves large ones to the viewport", () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    try {
      const { root, sessions, shelf, sent } = shellHarness();
      sessions.replace([session("s1", "build")]);
      shelf.handleHello(["shelf"]);
      shelf.handleList({
        req: null,
        id: "s1",
        items: [
          shelfItem({ file_id: "small", name: "small.png", size: 1024 }),
          shelfItem({ file_id: "big", name: "big.mp4", size: 10 * 1024 * 1024 }),
        ],
      });
      shelf.open(root);
      const gets = (): string[] =>
        sent
          .filter((line) => (JSON.parse(line) as { t: string }).t === "shelf_get")
          .map((line) => (JSON.parse(line) as { file_id: string }).file_id);
      // The preview is local before anybody taps; the video waits for its cell.
      expect(gets()).toEqual(["small"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("toggles mosaic and list and remembers the choice", () => {
    const { root, sessions, shelf } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    globalThis.localStorage?.removeItem(SHELF_VIEW_KEY);
    try {
      shelf.open(root);
      expect(root.querySelector(".shelf-view-toggle")?.textContent).toBe("List");
      expect(root.querySelector(".shelf-sections.shelf-list")).toBeNull();
      root.querySelector<HTMLButtonElement>(".shelf-view-toggle")?.click();
      expect(root.querySelector(".shelf-sections.shelf-list")).not.toBeNull();
      expect(root.querySelector(".shelf-view-toggle")?.textContent).toBe("Mosaic");
      expect(globalThis.localStorage?.getItem(SHELF_VIEW_KEY)).toBe("list");
      // Reopening keeps the list layout.
      shelf.close();
      shelf.open(root);
      expect(root.querySelector(".shelf-sections.shelf-list")).not.toBeNull();
    } finally {
      globalThis.localStorage?.removeItem(SHELF_VIEW_KEY);
    }
  });

  it("shows no uploader on the sessions home", () => {
    // The Files tab is the phone layout: the test window reports a wide
    // viewport with a fine pointer, which would hide the tab switch for
    // the computer column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const { root, sessions, shelf, shell } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf", "shelf_upload"]);
    shell.showSessions();
    // The shelf row is gone: the Files tab replaces it beside Sessions.
    expect(root.querySelector("#host-shelf-row")).toBeNull();
    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();
    expect(root.querySelector("#term-attach")).toBeNull();
    expect(root.querySelector("#term-attach-shelf")).toBeNull();
    expect(root.querySelector("#upload-tray")).toBeNull();
    expect(root.querySelector("#upload-input")).toBeNull();
  });

  it("offers guests no Files surfaces", () => {
    const list = document.createElement("div");
    renderSessions(
      list,
      [session("s1", "build")],
      Date.now(),
      { onOpen: () => {}, onNew: () => {} },
      undefined,
      true,
      true,
    );
    expect(list.querySelector("#host-shelf-row")).toBeNull();
  });

  it("clears in-flight deletes and the error line on a fresh hello", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    const items = () => [shelfItem({ file_id: "f1" }), shelfItem({ file_id: "f2", name: "second.png" })];
    shelf.handleList({ req: null, id: "s1", items: items() });
    // One delete is still in flight while another fails and leaves its line.
    cellCross(root, "f2")?.click();
    cellCross(root, "f1")?.click();
    const staleReq = deleteReqs(sent)[0]?.req ?? "";
    expect(
      shelf.handleError({ req: deleteReqs(sent)[1]?.req ?? "", code: "internal", message: "x" }),
    ).toBe(true);
    expect(root.querySelector<HTMLElement>("#shelf-delete-error")?.hidden).toBe(false);
    expect(cellCross(root, "f2")?.disabled).toBe(true);

    // A reconnect's hello ends the old connection: its pending state dies.
    shelf.handleHello(["shelf"]);
    shelf.handleList({ req: null, id: "s1", items: items() });
    expect(root.querySelector<HTMLElement>("#shelf-delete-error")?.hidden).toBe(true);
    expect(cellCross(root, "f2")?.disabled).toBe(false);
    expect(shelf.handleOk(staleReq)).toBe(false);

    // And deleting again works: the old pending never blocks the new one.
    cellCross(root, "f2")?.click();
    expect(deleteReqs(sent)).toHaveLength(3);
  });
});
