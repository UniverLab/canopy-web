// SPDX-License-Identifier: Apache-2.0
// The viewer's Delete: one attempt per tap, matched by req; the first of
// ok, not_found or the shelf_removed push settles the file; a failed
// attempt names its failure in the viewer, a settled one in the list.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";

const NO_ANSWER = "No answer from your computer. Try again.";
const LOST = "Connection lost. Try again when it is back.";

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "gradient.png",
    mime: "image/png",
    size: 4096,
    caption: null,
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

interface Harness {
  root: HTMLElement;
  shelf: ShelfController;
  sent: string[];
}

function harness(): Harness {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sent: string[] = [];
  const shelf = new ShelfController({
    send: (data) => {
      sent.push(data);
      return true;
    },
  });
  shelf.handleHello(["shelf"]);
  shelf.open(root);
  return { root, shelf, sent };
}

/** The delete requests sent, oldest first. */
function deleteReqs(sent: string[]): string[] {
  return sent
    .map((line) => JSON.parse(line) as { t: string; req: string })
    .filter((frame) => frame.t === "shelf_delete")
    .map((frame) => frame.req);
}

function viewerDelete(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>("#shelf-delete");
  if (!button) {
    throw new Error("no viewer Delete button");
  }
  return button;
}

function viewerError(): string | null {
  const line = document.querySelector<HTMLElement>("#shelf-viewer-error");
  return line && !line.hidden ? line.textContent : null;
}

function notice(): string | null {
  const line = document.querySelector<HTMLElement>("#shelf-delete-notice");
  return line && !line.hidden ? line.textContent : null;
}

/** Shows the list, then opens the viewer on the given file. */
function openViewer(h: Harness, items: ShelfItem[], fileId = "f1"): void {
  h.shelf.handleList({ req: null, id: "s1", items });
  h.root.querySelector<HTMLButtonElement>(`.shelf-cell[data-file-id="${fileId}"]`)?.click();
}

/** Taps Delete in the viewer and returns the req of that attempt. */
function tapDelete(h: Harness): string {
  viewerDelete().click();
  const reqs = deleteReqs(h.sent);
  const req = reqs[reqs.length - 1];
  if (!req) {
    throw new Error("no delete sent");
  }
  return req;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("viewer delete: the attempt", () => {
  it("disables the button and says Deleting… while the attempt is in flight", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);

    tapDelete(h);

    expect(viewerDelete().disabled).toBe(true);
    expect(viewerDelete().querySelector("svg")).not.toBeNull();
    expect(viewerDelete().querySelector(".btn-label")?.textContent).toBe("Deleting…");
  });

  it("fails after 10 seconds with the no-answer line, and the button works again", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    tapDelete(h);

    vi.advanceTimersByTime(9999);
    expect(viewerError()).toBeNull();
    vi.advanceTimersByTime(1);

    expect(viewerError()).toBe(NO_ANSWER);
    expect(viewerDelete().disabled).toBe(false);
    expect(viewerDelete().querySelector(".btn-label")?.textContent).toBe("Delete");
    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
  });

  it("paints Couldn't delete NAME for an error other than not_found, once", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    const req = tapDelete(h);

    h.shelf.handleError({ req, code: "internal", message: "disk" });
    expect(viewerError()).toBe("Couldn't delete gradient.png");
    expect(viewerDelete().disabled).toBe(false);

    // A second error for the attempt that already failed changes nothing.
    h.shelf.handleError({ req, code: "internal", message: "again" });
    expect(viewerError()).toBe("Couldn't delete gradient.png");
    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
  });

  it("each tap is its own attempt, and a retry is allowed only after a failure", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    const first = tapDelete(h);
    viewerDelete().click();
    expect(deleteReqs(h.sent)).toHaveLength(1);

    h.shelf.handleError({ req: first, code: "internal", message: "disk" });
    const second = tapDelete(h);

    expect(second).not.toBe(first);
    expect(deleteReqs(h.sent)).toHaveLength(2);
    expect(viewerError()).toBeNull();
  });

  it("a connection that drops mid-attempt fails it with the lost line", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    tapDelete(h);

    h.shelf.connectionDropped();

    expect(viewerError()).toBe(LOST);
    expect(viewerDelete().disabled).toBe(false);
    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
  });

  it("a connection that drops with nothing in flight changes nothing", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);

    h.shelf.connectionDropped();

    expect(viewerError()).toBeNull();
    expect(viewerDelete().disabled).toBe(false);
    expect(viewerDelete().querySelector(".btn-label")?.textContent).toBe("Delete");
  });
});

describe("viewer delete: the first signal settles the file", () => {
  it("an ok after a failed attempt closes the viewer with Deleted NAME", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    const req = tapDelete(h);
    vi.advanceTimersByTime(10000);

    expect(h.shelf.handleOk(req)).toBe(true);

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBe("Deleted gradient.png");
  });

  it("a removal push during a retry abandons the retry and closes the viewer", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    tapDelete(h);
    vi.advanceTimersByTime(10000);
    const retry = tapDelete(h);

    h.shelf.handleRemoved("f1");

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(viewerError()).toBeNull();
    expect(notice()).toBe("Deleted gradient.png");
    // The late ok of the abandoned retry is swallowed, never shown again.
    expect(h.shelf.handleOk(retry)).toBe(true);
    expect(notice()).toBe("Deleted gradient.png");
  });

  it("a late ok after the timeout closes the viewer with the notice", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    const req = tapDelete(h);
    vi.advanceTimersByTime(10000);
    expect(viewerError()).toBe(NO_ANSWER);

    h.shelf.handleOk(req);

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBe("Deleted gradient.png");
  });

  it("a not_found after a tap closes the viewer and removes the file", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    const req = tapDelete(h);

    h.shelf.handleError({ req, code: "not_found", message: "gone" });

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBe("Deleted gradient.png");
    expect(h.root.querySelectorAll(".shelf-cell")).toHaveLength(0);
  });

  it("a removal the person did not tap says NAME is no longer available", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);

    h.shelf.handleRemoved("f1");

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBe("gradient.png is no longer available");
  });

  it("an attempt for a file the viewer no longer shows is silent", () => {
    const h = harness();
    openViewer(h, [shelfItem(), shelfItem({ file_id: "f2", name: "second.png" })]);
    const req = tapDelete(h);
    document.querySelector<HTMLButtonElement>("#shelf-viewer-close")?.click();

    expect(h.shelf.handleOk(req)).toBe(true);

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBeNull();
  });

  it("a viewer moved to another file stays put when the old attempt settles", () => {
    const h = harness();
    openViewer(h, [shelfItem(), shelfItem({ file_id: "f2", name: "second.png" })]);
    const req = tapDelete(h);
    document.querySelector<HTMLButtonElement>("#shelf-next")?.click();

    h.shelf.handleOk(req);

    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
    expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("2 / 2");
    expect(notice()).toBeNull();
    expect(viewerError()).toBeNull();
  });
});

describe("viewer delete: the notice and the line", () => {
  it("the notice leaves the list after 4 seconds", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    h.shelf.handleRemoved("f1");
    expect(notice()).not.toBeNull();

    vi.advanceTimersByTime(3999);
    expect(notice()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(notice()).toBeNull();
  });

  it("a newer notice replaces the one showing and restarts its 4 seconds", () => {
    const h = harness();
    openViewer(h, [shelfItem(), shelfItem({ file_id: "f2", name: "second.png" })]);
    h.shelf.handleRemoved("f1");
    vi.advanceTimersByTime(2000);
    h.shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f2", name: "second.png" })] });
    h.root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
    h.shelf.handleRemoved("f2");

    expect(notice()).toBe("second.png is no longer available");
    vi.advanceTimersByTime(3999);
    expect(notice()).not.toBeNull();
  });

  it("opening a file removes the notice at once", () => {
    const h = harness();
    openViewer(h, [shelfItem(), shelfItem({ file_id: "f2", name: "second.png" })]);
    h.shelf.handleRemoved("f1");
    expect(notice()).not.toBeNull();

    h.root.querySelector<HTMLButtonElement>('.shelf-cell[data-file-id="f2"]')?.click();

    expect(notice()).toBeNull();
  });

  it("the error line is assertive and the notice polite live regions", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    tapDelete(h);
    vi.advanceTimersByTime(10000);

    const error = document.querySelector("#shelf-viewer-error");
    expect(error?.getAttribute("aria-live")).toBe("assertive");
    expect(error?.getAttribute("role")).toBe("alert");
    h.shelf.handleRemoved("f1");
    const status = document.querySelector("#shelf-delete-notice");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("role")).toBe("status");
  });

  it("keeps the notice and the error to one line cut with an ellipsis", () => {
    const css = readFileSync(join(process.cwd(), "apps/remote/web/src/shelf.css"), "utf8");
    expect(css).toMatch(
      /\.shelf-delete-notice,\s*\.viewer-delete-error\s*\{[^}]*white-space:\s*nowrap[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/,
    );
  });
});

describe("viewer delete: the viewer never moves by itself", () => {
  it("a new file elsewhere keeps the same viewer on the same file", () => {
    const h = harness();
    openViewer(h, [shelfItem()]);
    const overlay = document.querySelector("#shelf-viewer");

    h.shelf.handleAdded(shelfItem({ file_id: "f9", name: "newer.png", created_at: 1793100000_000 + 60_000 }));

    expect(document.querySelector("#shelf-viewer")).toBe(overlay);
    expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("2 / 2");
  });
});

describe("viewer delete: the tap counts since the viewer opened", () => {
  it("a tap on X, a move to Y and back still reads Deleted X when X settles", () => {
    const h = harness();
    openViewer(h, [shelfItem(), shelfItem({ file_id: "f2", name: "second.png" })]);
    const req = tapDelete(h);
    document.querySelector<HTMLButtonElement>("#shelf-next")?.click();
    document.querySelector<HTMLButtonElement>("#shelf-prev")?.click();

    h.shelf.handleOk(req);

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBe("Deleted gradient.png");
  });

  it("a removal of Y, not tapped, reads no longer available even after a tap on X", () => {
    const h = harness();
    openViewer(h, [shelfItem(), shelfItem({ file_id: "f2", name: "second.png" })]);
    tapDelete(h);
    vi.advanceTimersByTime(10000);
    document.querySelector<HTMLButtonElement>("#shelf-next")?.click();

    h.shelf.handleRemoved("f2");

    expect(notice()).toBe("second.png is no longer available");
  });
});

/** The Files page: the same grid and viewer, mounted as a page. */
function pageHarness(): Harness {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sent: string[] = [];
  const shelf = new ShelfController({
    send: (data) => {
      sent.push(data);
      return true;
    },
  });
  shelf.handleHello(["shelf"]);
  shelf.mountPage(root, () => null);
  return { root, shelf, sent };
}

describe("viewer delete: the trash icon for every file type", () => {
  const kinds: [string, string, string][] = [
    ["an image", "gradient.png", "image/png"],
    ["a video", "clip.mp4", "video/mp4"],
    ["an audio note", "hum.m4a", "audio/mp4"],
    ["an html page", "page.html", "text/html"],
    ["a pdf", "paper.pdf", "application/pdf"],
    ["a text note", "notes.txt", "text/plain"],
  ];

  it.each(kinds)("shows the trash icon, never backspace, for %s", (_label, name, mime) => {
    const h = pageHarness();
    h.shelf.handleList({ req: null, id: "s1", items: [shelfItem({ name, mime })] });
    h.root.querySelector<HTMLButtonElement>('.shelf-cell[data-file-id="f1"]')?.click();
    const button = viewerDelete();
    // The trash Lucide path, on the button itself and in its icon.
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.innerHTML).toContain("M3 6h18");
    // The keyboard's backspace icon never appears on the viewer.
    expect(button.innerHTML).not.toContain("m12 9 6 6");
    document.querySelector<HTMLButtonElement>("#shelf-viewer-close")?.click();
  });
});

describe("viewer delete on the Files page", () => {
  const kinds: [string, string, string][] = [
    ["an image", "gradient.png", "image/png"],
    ["a video", "clip.mp4", "video/mp4"],
    ["a markdown note", "notes.md", "text/markdown"],
  ];

  it.each(kinds)("deletes %s: pending, then the no-answer line, then a retry", (_label, name, mime) => {
    const h = pageHarness();
    h.shelf.handleList({ req: null, id: "s1", items: [shelfItem({ name, mime })] });
    h.root.querySelector<HTMLButtonElement>('.shelf-cell[data-file-id="f1"]')?.click();

    tapDelete(h);
    expect(viewerDelete().querySelector(".btn-label")?.textContent).toBe("Deleting…");
    vi.advanceTimersByTime(10000);
    expect(viewerError()).toBe(NO_ANSWER);
    expect(viewerDelete().disabled).toBe(false);

    tapDelete(h);
    expect(deleteReqs(h.sent)).toHaveLength(2);
  });

  it("settles a file on the page with the removal notice, not silently", () => {
    const h = pageHarness();
    h.shelf.handleList({ req: null, id: "s1", items: [shelfItem()] });
    h.root.querySelector<HTMLButtonElement>('.shelf-cell[data-file-id="f1"]')?.click();
    const req = tapDelete(h);

    h.shelf.handleOk(req);

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(notice()).toBe("Deleted gradient.png");
  });
});
