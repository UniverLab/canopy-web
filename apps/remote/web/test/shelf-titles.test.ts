// SPDX-License-Identifier: Apache-2.0
// Every shelf card and the full-screen viewer title each file with its own
// name, even when files share a caption, and show the caption below as
// secondary text only when present.

import { afterEach, describe, expect, it } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { saveOfflineShelf } from "../src/shelf-store.js";
import { SessionStore } from "../src/sessions.js";
import { ShelfViewer } from "../src/shelf-viewer.js";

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

function shellHarness(): { root: HTMLDivElement; sessions: SessionStore; shelf: ShelfController } {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sessions = new SessionStore();
  const shelf = new ShelfController({
    send: () => true,
    sessions,
  });
  createShell(root, sessions, CALLBACKS, { shelf });
  return { root, sessions, shelf };
}

function viewerHarness(items: ShelfItem[]): {
  root: HTMLDivElement;
  viewer: ShelfViewer;
} {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const blobs = new Map<string, string>(
    items.map((item) => [item.file_id, `blob:https://remote.test/${item.file_id}`]),
  );
  const viewer = new ShelfViewer({
    ensure: () => {},
    blobUrl: (id) => blobs.get(id) ?? null,
    blob: () => null,
    pin: () => {},
    unpin: () => {},
    onClose: () => {},
    onDelete: () => {},
    isDeletePending: () => false,
  });
  viewer.open(items, 0, root);
  return { root, viewer };
}

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("shelf file titles and captions", () => {
  it("titles files with the same caption by their own names, including long names differing at the end", () => {
    const { root, sessions, shelf } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);

    const prefix = "very-long-screen-recording-from-integration-suite-run-";
    const items = [
      shelfItem({
        file_id: "v1",
        name: `${prefix}01.mp4`,
        mime: "video/mp4",
        caption: "batch demo upload",
        created_at: 1793100000_000,
      }),
      shelfItem({
        file_id: "v2",
        name: `${prefix}02.mp4`,
        mime: "video/mp4",
        caption: "batch demo upload",
        created_at: 1793100001_000,
      }),
      shelfItem({
        file_id: "v3",
        name: `${prefix}03.mp4`,
        mime: "video/mp4",
        caption: "batch demo upload",
        created_at: 1793100002_000,
      }),
    ];
    shelf.handleList({ req: null, id: "s1", items });
    shelf.open(root);

    const cells = [...root.querySelectorAll<HTMLButtonElement>(".shelf-cell")];
    expect(cells).toHaveLength(3);

    // The shelf opens newest first, so the rows run from the last item back.
    const shown = [...items].reverse();
    const names = cells.map((cell) => cell.querySelector(".shelf-name")?.textContent);
    expect(names).toEqual(shown.map((i) => i.name));
    expect(new Set(names).size).toBe(3);

    for (let idx = 0; idx < shown.length; idx++) {
      const item = shown[idx]!;
      const cell = cells[idx]!;
      expect(cell.title).toBe(item.name);
      expect(cell.dataset.fileId).toBe(item.file_id);
      expect(cell.querySelector("img")?.alt).toBe(item.name);

      const text = cell.querySelector(".shelf-text");
      expect(text).not.toBeNull();
      const classes = [...(text?.children ?? [])].map((el) => el.className);
      expect(classes).toEqual(["shelf-name", "shelf-caption", "shelf-meta"]);
      expect(text?.querySelector(".shelf-name")?.textContent).toBe(item.name);
      expect(text?.querySelector(".shelf-caption")?.textContent).toBe("batch demo upload");
      expect(text?.querySelector(".shelf-meta")?.textContent).toContain("muse");

      const holder = cell.closest(".shelf-item");
      const download = holder?.querySelector<HTMLAnchorElement>(".shelf-download");
      expect(download?.download).toBe(item.name);
    }
  });

  it("omits .shelf-caption when caption is null, empty, or whitespace-only", () => {
    const { root, sessions, shelf } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [
        shelfItem({ file_id: "c-null", name: "null.png", caption: null, created_at: 1 }),
        shelfItem({ file_id: "c-empty", name: "empty.png", caption: "", created_at: 2 }),
        shelfItem({ file_id: "c-space", name: "space.png", caption: "   \t ", created_at: 3 }),
      ],
    });
    shelf.open(root);

    const cells = [...root.querySelectorAll<HTMLButtonElement>(".shelf-cell")];
    expect(cells).toHaveLength(3);
    for (const cell of cells) {
      expect(cell.querySelector(".shelf-caption")).toBeNull();
      const classes = [...(cell.querySelector(".shelf-text")?.children ?? [])].map(
        (el) => el.className,
      );
      expect(classes).toEqual(["shelf-name", "shelf-meta"]);
    }
  });

  it("shows name as title and caption as plain-text secondary line in the viewer, hiding empty captions across navigation and updates", () => {
    const xssCaption = `<script>alert("x")</script> & notes`;
    const first = shelfItem({
      file_id: "a",
      name: "clip-a.mp4",
      mime: "image/png",
      caption: xssCaption,
    });
    const second = shelfItem({
      file_id: "b",
      name: "clip-b.png",
      mime: "image/png",
      caption: null,
    });
    const third = shelfItem({
      file_id: "c",
      name: "clip-c.png",
      mime: "image/png",
      caption: "   ",
    });

    const { root, viewer } = viewerHarness([first, second, third]);
    const nameEl = root.querySelector<HTMLElement>("#shelf-name");
    const capEl = root.querySelector<HTMLElement>("#shelf-caption");
    const metaEl = root.querySelector<HTMLElement>("#shelf-meta");
    const imgEl = root.querySelector<HTMLImageElement>("#shelf-viewer-img");
    const dlEl = root.querySelector<HTMLAnchorElement>("#shelf-download");

    expect(nameEl?.textContent).toBe("clip-a.mp4");
    expect(capEl?.hidden).toBe(false);
    expect(capEl?.textContent).toBe(xssCaption);
    expect(capEl?.querySelector("script")).toBeNull();
    expect(imgEl?.alt).toBe("clip-a.mp4");
    expect(dlEl?.download).toBe("clip-a.mp4");
    expect(metaEl?.textContent).toContain("muse");

    // Step from captioned file to uncaptioned file: caption hides and clears.
    viewer.go(1);
    expect(nameEl?.textContent).toBe("clip-b.png");
    expect(capEl?.hidden).toBe(true);
    expect(capEl?.textContent).toBe("");
    expect(imgEl?.alt).toBe("clip-b.png");
    expect(dlEl?.download).toBe("clip-b.png");

    // Whitespace-only caption also stays hidden and empty.
    viewer.go(1);
    expect(nameEl?.textContent).toBe("clip-c.png");
    expect(capEl?.hidden).toBe(true);
    expect(capEl?.textContent).toBe("");
    expect(imgEl?.alt).toBe("clip-c.png");

    // Stepping back restores caption.
    viewer.go(1);
    expect(nameEl?.textContent).toBe("clip-a.mp4");
    expect(capEl?.hidden).toBe(false);
    expect(capEl?.textContent).toBe(xssCaption);

    // Metadata update while the same blob stays open refreshes chrome.
    viewer.setItems([{ ...first, name: "renamed-a.mp4", caption: "" }, second, third]);
    expect(nameEl?.textContent).toBe("renamed-a.mp4");
    expect(imgEl?.alt).toBe("renamed-a.mp4");
    expect(capEl?.hidden).toBe(true);
    expect(capEl?.textContent).toBe("");
    expect(dlEl?.download).toBe("renamed-a.mp4");

    viewer.close();
  });

  it("uses file name and optional caption in the union shelf, openPick, and offline hydration", () => {
    const { root, sessions, shelf } = shellHarness();
    sessions.replace([session("s1", "one"), session("s2", "two")]);
    shelf.handleHello(["shelf", "shelf_upload"]);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [shelfItem({ file_id: "u1", session_id: "s1", name: "first.mp4", caption: "shared" })],
    });
    shelf.handleList({
      req: null,
      id: "s2",
      items: [shelfItem({ file_id: "u2", session_id: "s2", name: "second.mp4", caption: null })],
    });

    // Union shelf
    shelf.open(root);
    const unionCells = [...root.querySelectorAll<HTMLButtonElement>(".shelf-cell")];
    expect(unionCells.map((c) => c.querySelector(".shelf-name")?.textContent)).toEqual([
      "first.mp4",
      "second.mp4",
    ]);
    expect(unionCells[0]?.querySelector(".shelf-caption")?.textContent).toBe("shared");
    expect(unionCells[1]?.querySelector(".shelf-caption")).toBeNull();
    shelf.close();

    // Attach-from-shelf picker
    shelf.openPick(root, () => {});
    const pickCells = [...root.querySelectorAll<HTMLButtonElement>(".shelf-cell")];
    expect(pickCells.map((c) => c.querySelector(".shelf-name")?.textContent)).toEqual([
      "first.mp4",
      "second.mp4",
    ]);
    expect(pickCells[0]?.querySelector(".shelf-caption")?.textContent).toBe("shared");
    expect(pickCells[1]?.querySelector(".shelf-caption")).toBeNull();
    shelf.close();

    // Offline hydrated shelf
    saveOfflineShelf(
      [
        shelfItem({ file_id: "off1", name: "cached-one.txt", mime: "text/plain", caption: "note" }),
        shelfItem({ file_id: "off2", name: "cached-two.txt", mime: "text/plain", caption: null }),
      ],
      new Map([["off1", "hello"]]),
    );
    const offline = shellHarness();
    expect(offline.shelf.hydrateOffline(true)).toBe(true);
    offline.shelf.open(offline.root);
    const offCells = [...offline.root.querySelectorAll<HTMLButtonElement>(".shelf-cell")];
    expect(offCells.map((c) => c.querySelector(".shelf-name")?.textContent)).toEqual([
      "cached-one.txt",
      "cached-two.txt",
    ]);
    expect(offCells[0]?.querySelector(".shelf-caption")?.textContent).toBe("note");
    expect(offCells[1]?.querySelector(".shelf-caption")).toBeNull();
    expect(offCells[0]?.querySelector("img")?.alt).toBe("cached-one.txt");
    expect(offCells[1]?.querySelector("img")?.alt).toBe("cached-two.txt");
  });
});
