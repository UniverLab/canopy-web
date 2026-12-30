// SPDX-License-Identifier: Apache-2.0
// HTML files in the shelf show a thumbnail of the start of the page: a
// sandboxed, networkless frame for files at or under 512 KiB, and the
// current icon mark for anything larger or broken.

import { afterEach, describe, expect, it } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { SessionStore } from "../src/sessions.js";
import { ShelfController } from "../src/shelf-controller.js";
import { ShelfSheet, renderShelfSections } from "../src/shelf.js";
import type { SheetOwner, ShelfCellHooks, ShelfGridOwner } from "../src/shelf.js";
import { ShelfPage } from "../src/shelf-page.js";
import type { ShelfPageOwner } from "../src/shelf-page.js";
import {
  HTML_FRAME_CSP,
  buildHtmlThumb,
  mountHtmlThumb,
} from "../src/shelf-html-thumb.js";
import { HTML_THUMB_BYTES, shouldFetchHtmlThumb } from "../src/shelf-html-thumb.js";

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

function htmlItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "h1",
    session_id: "s1",
    name: "page.html",
    mime: "text/html",
    size: 10 * 1024,
    caption: null,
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

/** The one cell the sections build for a single Yours file. */
function cellFor(item: ShelfItem, urls: Map<string, string>): HTMLElement {
  const owner: ShelfGridOwner = {
    blobUrl: (fileId) => urls.get(fileId) ?? null,
    isYours: () => true,
    onDelete: null,
    isDeletePending: () => false,
    canSend: () => false,
  };
  const hooks: ShelfCellHooks = { onTap: () => {}, onSend: () => {} };
  const [section] = renderShelfSections(owner, [item], hooks);
  const cell = section.querySelector<HTMLElement>(".shelf-cell");
  expect(cell).not.toBeNull();
  return cell!;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("html thumbnail gate", () => {
  it("fetches html at or under 512 KiB, and nothing else for its thumbnail", () => {
    expect(shouldFetchHtmlThumb(htmlItem())).toBe(true);
    expect(shouldFetchHtmlThumb(htmlItem({ size: HTML_THUMB_BYTES }))).toBe(true);
    expect(shouldFetchHtmlThumb(htmlItem({ size: HTML_THUMB_BYTES + 1 }))).toBe(false);
    expect(
      shouldFetchHtmlThumb(htmlItem({ name: "photo.png", mime: "image/png" })),
    ).toBe(false);
    // The host's silence plus an .html extension still earns a thumbnail.
    expect(
      shouldFetchHtmlThumb(htmlItem({ mime: "application/octet-stream" })),
    ).toBe(true);
    expect(HTML_THUMB_BYTES).toBe(512 * 1024);
  });
});

describe("html thumbnail cell", () => {
  it("shows a sandboxed frame with the blob page for a small html file", () => {
    const cell = cellFor(htmlItem(), new Map([["h1", "blob:thumb-small"]]));
    const frame = cell.querySelector("iframe.shelf-thumb-html");
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute("src")).toBe("blob:thumb-small");
    expect(cell.classList.contains("loaded")).toBe(true);
    expect(cell.querySelector("img")?.hidden).toBe(true);
  });

  it("runs no script: the frame carries an empty sandbox", () => {
    const cell = cellFor(htmlItem(), new Map([["h1", "blob:thumb-small"]]));
    const frame = cell.querySelector("iframe.shelf-thumb-html");
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.getAttribute("sandbox")).not.toContain("allow-scripts");
  });

  it("keeps the frame out of reach: no tab stop and hidden from readers", () => {
    const cell = cellFor(htmlItem(), new Map([["h1", "blob:thumb-small"]]));
    const frame = cell.querySelector("iframe.shelf-thumb-html");
    expect(frame?.getAttribute("tabindex")).toBe("-1");
    expect(frame?.getAttribute("aria-hidden")).toBe("true");
  });

  it("makes no network request: the policy blocks everything but the blob page", () => {
    const cell = cellFor(htmlItem(), new Map([["h1", "blob:thumb-small"]]));
    const frame = cell.querySelector("iframe.shelf-thumb-html");
    const csp = frame?.getAttribute("csp") ?? "";
    expect(csp).toContain("default-src 'none'");
    const src = frame?.getAttribute("src") ?? "";
    expect(src.startsWith("blob:")).toBe(true);
    expect(src).not.toContain("http");
  });

  it("thumbs an html file of exactly 512 KiB", () => {
    const cell = cellFor(
      htmlItem({ file_id: "exact", size: HTML_THUMB_BYTES }),
      new Map([["exact", "blob:thumb-exact"]]),
    );
    expect(cell.querySelector("iframe.shelf-thumb-html")).not.toBeNull();
    expect(cell.classList.contains("loaded")).toBe(true);
  });

  it("keeps the icon mark for an html file above 512 KiB", () => {
    const cell = cellFor(
      htmlItem({ file_id: "big", size: HTML_THUMB_BYTES + 1 }),
      new Map([["big", "blob:thumb-big"]]),
    );
    expect(cell.querySelector("iframe.shelf-thumb-html")).toBeNull();
    expect(cell.classList.contains("loaded")).toBe(false);
    expect(cell.querySelector(".shelf-mark")?.textContent).toBe("html");
  });

  it("falls back to the icon mark when the thumbnail frame breaks", () => {
    const cell = cellFor(htmlItem(), new Map([["h1", "blob:thumb-small"]]));
    const frame = cell.querySelector("iframe.shelf-thumb-html");
    expect(frame).not.toBeNull();
    frame!.dispatchEvent(new Event("error"));
    expect(cell.querySelector("iframe.shelf-thumb-html")).toBeNull();
    expect(cell.classList.contains("loaded")).toBe(false);
    expect(cell.querySelector(".shelf-mark")?.textContent).toBe("html");
  });
});

describe("html thumbnail downloads", () => {
  it("never downloads a whole large file for a thumbnail", () => {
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
    createShell(root, sessions, CALLBACKS, { shelf });
    try {
      sessions.replace([session("s1", "build")]);
      shelf.handleHello(["shelf"]);
      shelf.handleList({
        req: null,
        id: "s1",
        items: [
          htmlItem({ file_id: "small", size: 10 * 1024, created_at: 1793100000_000 }),
          htmlItem({ file_id: "exact", size: HTML_THUMB_BYTES, created_at: 1793100001_000 }),
          htmlItem({
            file_id: "big",
            size: HTML_THUMB_BYTES + 1,
            created_at: 1793100002_000,
          }),
        ],
      });
      shelf.open(root);
      const gets = (): string[] =>
        sent
          .filter((line) => (JSON.parse(line) as { t: string }).t === "shelf_get")
          .map((line) => (JSON.parse(line) as { file_id: string }).file_id);
      // The small and the exactly-capped file come down; the byte over
      // the cap is never asked for, so no whole large file is downloaded.
      expect(gets()).toHaveLength(2);
      expect(gets()).toEqual(expect.arrayContaining(["small", "exact"]));
      expect(gets()).not.toContain("big");
    } finally {
      shelf.close();
    }
  });
});

describe("html thumbnail blob arrival", () => {
  function sheetOwner(items: ShelfItem[]): SheetOwner {
    return {
      items: () => items,
      ensure: () => {},
      requestAll: () => {},
      markSeen: () => {},
      blobUrl: () => null,
      blob: () => null,
      isYours: () => true,
      onDelete: null,
      canSend: () => false,
      onSend: null,
      onClosed: () => {},
    };
  }

  function pageOwner(items: ShelfItem[]): ShelfPageOwner {
    return {
      items: () => items,
      ensure: () => {},
      requestAll: () => {},
      markSeen: () => {},
      blobUrl: () => null,
      blob: () => null,
      isYours: () => true,
      onDelete: null,
      canSend: () => false,
      onSend: null,
      uploadEnabled: () => false,
      startUploads: () => {},
      uploadTarget: () => null,
    };
  }

  // happy-dom cannot load a blob: page inside a connected document, so it
  // drops the frame on append; the frame itself is covered detached below.
  // What the arrival path must still do — and only the html branch does —
  // is mark the cell loaded and mount the thumbnail frame at the blob.
  it("marks the cell in the sheet when the blob arrives after render", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const sheet = new ShelfSheet(
      sheetOwner([htmlItem({ file_id: "late", size: 300 * 1024 })]),
    );
    sheet.open(root);
    try {
      // Nothing is local yet, so the cell keeps its icon mark.
      expect(root.querySelector(".shelf-cell")?.classList.contains("loaded")).toBe(false);
      sheet.applyBlob("late", "blob:thumb-late");
      expect(root.querySelector(".shelf-cell")?.classList.contains("loaded")).toBe(true);
      expect(root.querySelector(".shelf-download")).toBeNull();
    } finally {
      sheet.close();
    }
  });

  it("marks the cell in the page when the blob arrives after render", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const page = new ShelfPage(
      pageOwner([htmlItem({ file_id: "late", size: 300 * 1024 })]),
    );
    page.mount(root);
    try {
      expect(root.querySelector(".shelf-cell")?.classList.contains("loaded")).toBe(false);
      page.applyBlob("late", "blob:thumb-late");
      expect(root.querySelector(".shelf-cell")?.classList.contains("loaded")).toBe(true);
      expect(root.querySelector(".shelf-download")).toBeNull();
    } finally {
      page.unmount();
    }
  });

  it("builds an inert frame that loads nothing but the blob page", () => {
    const frame = buildHtmlThumb("blob:thumb");
    expect(frame.className).toBe("shelf-thumb-html");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("csp")).toBe(HTML_FRAME_CSP);
    expect(frame.getAttribute("csp")).toContain("default-src 'none'");
    expect(frame.getAttribute("src")).toBe("blob:thumb");
    expect(frame.getAttribute("tabindex")).toBe("-1");
    expect(frame.getAttribute("aria-hidden")).toBe("true");
  });

  it("mounts the frame once and falls back to the mark on error", () => {
    const thumb = document.createElement("span");
    const cell = document.createElement("div");
    mountHtmlThumb(thumb, cell, "blob:thumb");
    // A second arrival must not stack a second frame.
    mountHtmlThumb(thumb, cell, "blob:thumb");
    expect(thumb.querySelectorAll("iframe.shelf-thumb-html")).toHaveLength(1);
    expect(cell.classList.contains("loaded")).toBe(true);
    thumb.querySelector("iframe")!.dispatchEvent(new Event("error"));
    expect(thumb.querySelector("iframe.shelf-thumb-html")).toBeNull();
    expect(cell.classList.contains("loaded")).toBe(false);
  });
});
