// SPDX-License-Identifier: Apache-2.0
// The session shelf outside the browser: the transfer queue (parts,
// sha256, concurrency, busy), the blob URL cache, the unseen badge and
// the two surfaces — all of it gated on hello.features "shelf".

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { BlobLru, ShelfFetcher } from "../src/shelf-store.js";
import { ShelfController } from "../src/shelf-controller.js";
import { HOME_TAB_KEY } from "../src/graph-route.js";
import { SessionStore } from "../src/sessions.js";
import { WAIT_MS, ViewerDownload } from "../src/shelf-viewer-download.js";
import { ShelfViewer } from "../src/shelf-viewer.js";
import { renderShelfSections } from "../src/shelf.js";
import type { ShelfCellHooks, ShelfGridOwner } from "../src/shelf.js";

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

interface TransferHarness {
  sent: string[];
  blobs: { fileId: string; url: string; bytes: Uint8Array }[];
  fetcher: ShelfFetcher;
  lru: BlobLru;
}

function transferHarness(maxBytes?: number): TransferHarness {
  const sent: string[] = [];
  const blobs: { fileId: string; url: string; bytes: Uint8Array }[] = [];
  const lru = new BlobLru(maxBytes);
  const fetcher = new ShelfFetcher({
    send: (data) => {
      sent.push(data);
      return true;
    },
    lru,
    onBlob: (fileId, url, bytes) => blobs.push({ fileId, url, bytes }),
  });
  return { sent, blobs, fetcher, lru };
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

describe("shelf transfers", () => {
  it("reassembles parts in order and matches the sha256", () => {
    const { sent, blobs, fetcher, lru } = transferHarness();
    const target = shelfItem();
    fetcher.ensure(target);
    expect(sent).toHaveLength(1);
    const req = (JSON.parse(sent[0] ?? "") as { req: string }).req;

    const original = new Uint8Array(40 * 1024);
    for (let i = 0; i < original.length; i += 1) {
      original[i] = (i * 31 + 7) % 256;
    }
    const PART = 12 * 1024;
    const count = Math.ceil(original.length / PART);
    expect(count).toBeGreaterThan(1);
    for (let part = 0; part < count; part += 1) {
      const handled = fetcher.handlePart({
        req,
        file_id: target.file_id,
        part,
        data: original.subarray(part * PART, Math.min(original.length, (part + 1) * PART)),
        last: part === count - 1,
      });
      expect(handled).toBe(true);
    }

    expect(blobs).toHaveLength(1);
    const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
    expect(sha(blobs[0]!.bytes)).toBe(sha(original));
    expect(blobs[0]!.url).toMatch(/^blob:/);
    expect(blobs[0]!.fileId).toBe(target.file_id);
    expect(lru.get(target.file_id)).toBe(blobs[0]!.url);

    // Cached now: the same cell asks for nothing.
    fetcher.ensure(target);
    expect(sent).toHaveLength(1);
  });

  it("types the blob with the extension's mime when the host is silent", () => {
    const { sent, fetcher, lru } = transferHarness();
    fetcher.ensure(
      shelfItem({ file_id: "h", name: "page.html", mime: "application/octet-stream" }),
    );
    const req = (JSON.parse(sent[0] ?? "") as { req: string }).req;
    fetcher.handlePart({
      req,
      file_id: "h",
      part: 0,
      data: new TextEncoder().encode("<b>hi</b>"),
      last: true,
    });
    // The frame navigates the blob: an octet-stream blob would download.
    expect(lru.blob("h")?.type).toBe("text/html");

    // And a specific host type still wins over the extension.
    fetcher.ensure(shelfItem({ file_id: "p", name: "photo.mp4", mime: "image/png" }));
    const second = (JSON.parse(sent[1] ?? "") as { req: string }).req;
    fetcher.handlePart({
      req: second,
      file_id: "p",
      part: 0,
      data: new Uint8Array([1, 2, 3]),
      last: true,
    });
    expect(lru.blob("p")?.type).toBe("image/png");
  });

  it("runs at most two transfers and finishes the queue behind them", () => {
    const { sent, fetcher } = transferHarness();
    const one = shelfItem({ file_id: "f1" });
    const two = shelfItem({ file_id: "f2" });
    const three = shelfItem({ file_id: "f3" });
    fetcher.ensure(one);
    fetcher.ensure(two);
    fetcher.ensure(three);
    expect(sent).toHaveLength(2);

    const first = (JSON.parse(sent[0] ?? "") as { req: string; file_id: string }).req;
    fetcher.handlePart({
      req: first,
      file_id: "f1",
      part: 0,
      data: new Uint8Array([1, 2, 3]),
      last: true,
    });
    expect(sent).toHaveLength(3);
    // The third file is the one that started, not a duplicate of any other.
    const asked = sent.map((frame) => (JSON.parse(frame) as { file_id: string }).file_id);
    expect(asked).toEqual(["f1", "f2", "f3"]);
  });

  it("retries a busy file after 500 ms and gives up on not_found", () => {
    vi.useFakeTimers();
    try {
      const { sent, fetcher } = transferHarness();
      fetcher.ensure(shelfItem());
      const req = (JSON.parse(sent[0] ?? "") as { req: string }).req;
      expect(
        fetcher.handleError({ req, code: "busy", message: "shelf is busy" }),
      ).toBe(true);
      expect(sent).toHaveLength(1);
      vi.advanceTimersByTime(499);
      expect(sent).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain('"shelf_get"');

      // not_found is terminal: asking again would change nothing.
      const second = (JSON.parse(sent[1] ?? "") as { req: string }).req;
      expect(
        fetcher.handleError({ req: second, code: "not_found", message: "gone" }),
      ).toBe(true);
      fetcher.ensure(shelfItem());
      expect(sent).toHaveLength(3);

      // Somebody else's error is not this fetcher's business.
      expect(
        fetcher.handleError({ req: "r-other", code: "busy", message: "x" }),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("blob url cache", () => {
  it("revokes evicted urls and keeps a file bigger than the cap", () => {
    const revoked: string[] = [];
    const spy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation((url: string) => {
        revoked.push(url);
      });
    try {
      const lru = new BlobLru(1000);
      const a = lru.put("a", new Uint8Array(600), "image/png");
      const b = lru.put("b", new Uint8Array(600), "image/png");
      // Over the cap: the least recently used url goes first.
      expect(revoked).toEqual([a]);
      expect(lru.get("a")).toBeNull();
      expect(lru.get("b")).toBe(b);
      expect(lru.bytes).toBe(600);

      const c = lru.put("c", new Uint8Array(600), "image/svg+xml");
      expect(revoked).toEqual([a, b]);
      expect(lru.get("b")).toBeNull();
      expect(lru.get("c")).toBe(c);

      // One file larger than the whole cap still stays on screen.
      const big = lru.put("big", new Uint8Array(4000), "image/png");
      expect(lru.get("big")).toBe(big);
      expect(lru.get("c")).toBeNull();
      expect(lru.bytes).toBe(4000);
      expect(revoked).toEqual([a, b, c]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps a pinned file past the cap until it is unpinned", () => {
    const revoked: string[] = [];
    const spy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation((url: string) => {
        revoked.push(url);
      });
    try {
      const lru = new BlobLru(1000);
      const a = lru.put("a", new Uint8Array(100), "image/png");
      lru.pin("a");
      const b = lru.put("b", new Uint8Array(500), "image/png");
      const c = lru.put("c", new Uint8Array(500), "image/png");
      // Over the cap, but the file on screen stays; the others go first.
      expect(revoked).toEqual([b]);
      expect(lru.get("a")).toBe(a);
      expect(lru.get("c")).toBe(c);

      // The viewer moved on: the file follows the normal rule again.
      lru.unpin("a");
      lru.put("d", new Uint8Array(500), "image/png");
      expect(revoked).toHaveLength(2);
      expect(revoked[1]).toBe(a);
      expect(lru.get("a")).toBeNull();

      // A removed file goes at once, even pinned, and leaves no pin behind.
      lru.pin("c");
      lru.evict("c");
      expect(revoked).toHaveLength(3);
      expect(revoked[2]).toBe(c);
      expect(lru.get("c")).toBeNull();

      // Signing out releases every file, pins included.
      lru.pin("d");
      lru.clear();
      expect(lru.bytes).toBe(0);
      expect(revoked).toHaveLength(4);
      // Pin was cleared too, so a new file under the same id evicts normally.
      const d2 = lru.put("d", new Uint8Array(600), "image/png");
      lru.put("e", new Uint8Array(600), "image/png");
      expect(revoked).toHaveLength(5);
      expect(revoked[4]).toBe(d2);
    } finally {
      spy.mockRestore();
    }
  });

  it("evicts one file's url on request and ignores an unknown id", () => {
    const revoked: string[] = [];
    const spy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation((url: string) => {
        revoked.push(url);
      });
    try {
      const lru = new BlobLru(1000);
      const a = lru.put("a", new Uint8Array(100), "image/png");
      lru.put("b", new Uint8Array(100), "image/png");
      lru.evict("a");
      expect(revoked).toEqual([a]);
      expect(lru.get("a")).toBeNull();
      expect(lru.get("b")).not.toBeNull();
      expect(lru.bytes).toBe(100);
      // Evicting what the cache never held changes nothing.
      lru.evict("missing");
      expect(revoked).toEqual([a]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("viewer pinned playback", () => {
  const BASE = 1793100000_000;

  function clip(overrides: Partial<ShelfItem> = {}): ShelfItem {
    return shelfItem({
      file_id: "v",
      name: "clip.mp4",
      mime: "video/mp4",
      size: 4,
      caption: null,
      created_at: BASE,
      ...overrides,
    });
  }

  function fillerBytes(seed: number): Uint8Array {
    const bytes = new Uint8Array(400);
    bytes.fill(seed);
    return bytes;
  }

  /** Complete one file's transfer through the controller, oldest first. */
  function feedBytes(harness: ShellHarness, fileId: string, bytes: Uint8Array): void {
    const frame = (line: string): { t: string; req: string; file_id: string } => JSON.parse(line);
    const get = harness.sent
      .map(frame)
      .filter((entry) => entry.t === "shelf_get" && entry.file_id === fileId)
      .pop();
    expect(get).toBeDefined();
    harness.shelf.handlePart({ req: get!.req, file_id: fileId, part: 0, data: bytes, last: true });
  }

  function openClip(harness: ShellHarness): string {
    const { root, shelf } = harness;
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({ req: null, id: "s1", items: [clip()] });
    root.querySelector<HTMLButtonElement>('.shelf-cell[data-file-id="v"]')?.click();
    feedBytes(harness, "v", new Uint8Array([0, 1, 2, 3]));
    const src = document.querySelector<HTMLVideoElement>("#shelf-viewer-video")?.getAttribute("src");
    expect(src).toMatch(/^blob:/);
    return src ?? "";
  }

  it("keeps the open file cached while later arrivals overflow the cap", () => {
    const harness = shellHarness(1000);
    const { root, shelf } = harness;
    const revoked: string[] = [];
    const spy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation((url: string) => {
        revoked.push(url);
      });
    try {
      const src = openClip(harness);
      // Enough other files arrive to fill the cache past its cap.
      shelf.handleList({
        req: null,
        id: "s1",
        items: [
          clip(),
          ...[1, 2, 3, 4].map((n) =>
            shelfItem({
              file_id: `f${n}`,
              name: `still-${n}.png`,
              mime: "image/png",
              size: 400,
              caption: null,
              created_at: BASE + n * 60_000,
            }),
          ),
        ],
      });
      // The shelf asks newest first, so the arrivals finish in that order.
      for (const n of [4, 3, 2, 1]) {
        feedBytes(harness, `f${n}`, fillerBytes(n));
      }
      // The playing file's url is never the price of room.
      expect(revoked).not.toContain(src);
      const video = document.querySelector<HTMLVideoElement>("#shelf-viewer-video");
      expect(video?.hidden).toBe(false);
      expect(video?.getAttribute("src")).toBe(src);

      // Closing the viewer returns the file to the normal rule.
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(document.querySelector("#shelf-viewer")).toBeNull();
      expect(root.querySelector('[data-sheet="shelf"]')).not.toBeNull();
      shelf.handleList({
        req: null,
        id: "s1",
        items: [
          clip(),
          ...[5, 6, 7].map((n) =>
            shelfItem({
              file_id: `f${n}`,
              name: `still-${n}.png`,
              mime: "image/png",
              size: 400,
              caption: null,
              created_at: BASE + n * 60_000,
            }),
          ),
        ],
      });
      for (const n of [7, 6, 5]) {
        feedBytes(harness, `f${n}`, fillerBytes(n));
      }
      // Unpinned, the old file goes like any other once the cap fills.
      expect(revoked).toContain(src);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps playing across list changes and a reconnect, and follows a delete", () => {
    const harness = shellHarness();
    const { sessions, shelf } = harness;
    sessions.replace([session("s1", "build")]);
    const src = openClip(harness);
    const overlay = document.querySelector("#shelf-viewer");
    expect(overlay).not.toBeNull();
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    try {
      const late = shelfItem({
        file_id: "f2",
        name: "long.mp4",
        mime: "video/mp4",
        size: 10 * 1024 * 1024,
        caption: null,
        created_at: BASE + 60_000,
      });

      // An arrival, a fresh list and a reconnect (empty host reply first)
      // leave the media alone.
      shelf.handleAdded(late);
      shelf.handleList({ req: null, id: "s1", items: [clip(), late] });
      shelf.handleHello(["shelf"]);
      shelf.handleList({ req: null, id: null, items: [] });
      expect(document.querySelector("#shelf-viewer")).toBe(overlay);
      expect(document.querySelector<HTMLVideoElement>("#shelf-viewer-video")?.getAttribute("src")).toBe(src);
      expect(pauseSpy).not.toHaveBeenCalled();
      expect(loadSpy).not.toHaveBeenCalled();
      shelf.handleList({ req: null, id: "s1", items: [clip(), late] });
      expect(document.querySelector("#shelf-viewer")).toBe(overlay);
      const video = document.querySelector<HTMLVideoElement>("#shelf-viewer-video");
      expect(video?.hidden).toBe(false);
      expect(video?.getAttribute("src")).toBe(src);
      // Newest first: the late file leads, so the clip is second.
      expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("2 / 2");
      expect(pauseSpy).not.toHaveBeenCalled();
      expect(loadSpy).not.toHaveBeenCalled();

      // A removal elsewhere leaves the viewer on the file it shows; the
      // removal of the file on screen closes it, with a word in the list.
      shelf.handleRemoved("f2");
      expect(document.querySelector("#shelf-viewer")).toBe(overlay);
      expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("1 / 1");
      expect(loadSpy).not.toHaveBeenCalled();
      shelf.handleRemoved("v");
      expect(document.querySelector("#shelf-viewer")).toBeNull();
      expect(document.querySelector("#shelf-delete-notice")?.textContent).toBe("clip.mp4 is no longer available");

      // A session gone after reconnect drops its stale shelf.
      shelf.handleList({ req: null, id: "s1", items: [clip()] });
      shelf.handleHello(["shelf"]);
      sessions.replace([]);
      expect(harness.root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    } finally {
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});

describe("preview by sniffed mime", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  function openFile(
    harness: ShellHarness,
    item: ShelfItem,
    bytes: Uint8Array,
  ): void {
    harness.shelf.handleHello(["shelf"]);
    harness.shelf.open(harness.root);
    harness.shelf.handleList({ req: null, id: "s1", items: [item] });
    harness.root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
    const get = harness.sent
      .map((line) => JSON.parse(line) as { t: string; req?: string })
      .filter((frame) => frame.t === "shelf_get")
      .pop();
    harness.shelf.handlePart({
      req: get?.req ?? "",
      file_id: item.file_id,
      part: 0,
      data: bytes,
      last: true,
    });
  }

  it("renders markdown as formatted text, never markup", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "md", name: "notes.md", mime: "text/markdown", caption: null }),
      new TextEncoder().encode("# Title\n<script>alert(1)</script>"),
    );
    await tick();
    const md = document.querySelector<HTMLElement>("#shelf-viewer-md");
    expect(md?.hidden).toBe(false);
    expect(md?.querySelector("h1")?.textContent).toBe("Title");
    expect(md?.textContent).toContain("<script>alert(1)</script>");
    expect(document.querySelector("#shelf-viewer script")).toBeNull();
    expect(document.querySelector<HTMLElement>("#shelf-viewer-card")?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>("#shelf-viewer-text")?.hidden).toBe(true);
    // Download and Delete stay available for markdown.
    expect(document.querySelector("#shelf-download")).not.toBeNull();
    expect(document.querySelector("#shelf-delete")).not.toBeNull();
  });

  it("shows a guest html file inside a sandboxed frame with an opaque origin", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "html", name: "page.html", mime: "text/html", caption: null, origin: "device" }),
      new TextEncoder().encode("<b>hi</b><script>alert(1)</script>"),
    );
    await tick();
    await tick();
    const frame = document.querySelector<HTMLIFrameElement>("#shelf-viewer-html");
    expect(frame?.hidden).toBe(false);
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.getAttribute("src")).toMatch(/^blob:/);
    // A guest file stays still: no running frame, Enable JS offered.
    expect(document.querySelector("#shelf-viewer-run-frame")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>("#shelf-viewer-run")?.textContent).toBe(
      "Enable JS",
    );
    // The frame's own policy blocks its network while inline styles
    // and embedded data: images keep working.
    const csp = frame?.getAttribute("csp") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src data:");
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(document.querySelector("#shelf-viewer script")).toBeNull();
    expect(document.querySelector<HTMLElement>("#shelf-viewer-card")?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>("#shelf-viewer-text")?.hidden).toBe(true);
    // Download and Delete stay available for HTML.
    expect(document.querySelector("#shelf-download")).not.toBeNull();
    expect(document.querySelector("#shelf-delete")).not.toBeNull();
  });

  it("plays video inline with controls and no autoplay", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "v", name: "clip.mp4", mime: "video/mp4", caption: null }),
      new Uint8Array([0, 1, 2, 3]),
    );
    await tick();
    const video = document.querySelector<HTMLVideoElement>("#shelf-viewer-video");
    expect(video?.hidden).toBe(false);
    expect(video?.controls).toBe(true);
    expect(video?.playsInline).toBe(true);
    expect(video?.autoplay).toBe(false);
    expect(video?.getAttribute("preload")).toBe("metadata");
    expect(video?.getAttribute("src")).toMatch(/^blob:/);
    expect(document.querySelector("#shelf-download")).not.toBeNull();
    expect(document.querySelector("#shelf-delete")).not.toBeNull();
  });

  it("plays audio with native controls", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "a", name: "song.mp3", mime: "audio/mpeg", caption: null }),
      new Uint8Array([0, 1, 2, 3]),
    );
    await tick();
    const audio = document.querySelector<HTMLAudioElement>("#shelf-viewer-audio");
    expect(audio?.hidden).toBe(false);
    expect(audio?.controls).toBe(true);
    expect(audio?.getAttribute("src")).toMatch(/^blob:/);
    expect(document.querySelector("#shelf-download")).not.toBeNull();
    expect(document.querySelector("#shelf-delete")).not.toBeNull();
  });

  it("falls back to the download card when an image cannot decode", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "img", name: "photo.png", mime: "image/png", caption: null }),
      new Uint8Array([0, 1, 2, 3]),
    );
    await tick();
    const img = document.querySelector<HTMLImageElement>("#shelf-viewer-img");
    expect(img?.hidden).toBe(false);
    img?.dispatchEvent(new Event("error"));
    const card = document.querySelector<HTMLElement>("#shelf-viewer-card");
    expect(card?.hidden).toBe(false);
    expect(card?.textContent).toContain("photo.png");
    expect(card?.textContent).toContain("Download");
  });

  it("falls back to the download card when media cannot play", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "v", name: "clip.mp4", mime: "video/mp4", caption: null }),
      new Uint8Array([0, 1, 2, 3]),
    );
    await tick();
    const video = document.querySelector<HTMLVideoElement>("#shelf-viewer-video");
    expect(video?.hidden).toBe(false);
    video?.dispatchEvent(new Event("error"));
    const card = document.querySelector<HTMLElement>("#shelf-viewer-card");
    expect(card?.hidden).toBe(false);
    expect(card?.textContent).toContain("clip.mp4");
    expect(card?.textContent).toContain("Download");
  });

  it("renders markdown links, lists, tables and code, safely", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "md", name: "notes.md", mime: "text/markdown", caption: null }),
      new TextEncoder().encode(
        "# Title\n\n- **bold** and *italic* with `code`\n\n" +
          "[safe](https://example.com) and [evil](javascript:alert(1))\n\n" +
          "| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n",
      ),
    );
    await tick();
    const md = document.querySelector<HTMLElement>("#shelf-viewer-md");
    expect(md?.hidden).toBe(false);
    expect(md?.querySelector("h1")?.textContent).toBe("Title");
    expect(md?.querySelector("strong")?.textContent).toBe("bold");
    expect(md?.querySelector("em")?.textContent).toBe("italic");
    expect(md?.querySelector("ul li")?.textContent).toContain("bold");
    const safe = md?.querySelector('a[href="https://example.com"]');
    expect(safe?.getAttribute("target")).toBe("_blank");
    expect(safe?.getAttribute("rel")).toBe("noopener");
    const evil = [...(md?.querySelectorAll("a") ?? [])].find(
      (a) => a.textContent === "evil",
    );
    expect(evil?.getAttribute("href")).toBeNull();
    expect(document.querySelector("#shelf-viewer script")).toBeNull();
    // Wide tables and code scroll inside their own box.
    expect(md?.querySelector("table")).not.toBeNull();
    expect(md?.querySelectorAll(".md-scroll")).toHaveLength(2);
    expect(md?.querySelector("pre")?.textContent).toContain("const x = 1;");
  });

  it("derives the viewer from the extension when the host is silent", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "v", name: "clip.mp4", mime: "application/octet-stream", caption: null }),
      new Uint8Array([0, 1, 2, 3]),
    );
    await tick();
    expect(document.querySelector<HTMLVideoElement>("#shelf-viewer-video")?.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>("#shelf-viewer-card")?.hidden).toBe(true);
  });

  it("auto-runs a scripted page the owner's session sent, with no click", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "own", name: "page.html", mime: "text/html", caption: null }),
      new TextEncoder().encode("<b>hi</b><script>alert(1)</script>"),
    );
    await tick();
    await tick();
    const frame = document.querySelector<HTMLIFrameElement>("#shelf-viewer-run-frame");
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame?.getAttribute("src")).toBe("/run/");
    expect(document.querySelector<HTMLButtonElement>("#shelf-viewer-run")?.textContent).toBe(
      "Disable JS",
    );
    expect(document.querySelector<HTMLElement>("#shelf-viewer-run-note")?.textContent).toBe(
      "This page runs without internet access",
    );
  });

  it("frames the extension's html when the host is silent", async () => {
    const harness = shellHarness();
    openFile(
      harness,
      shelfItem({ file_id: "h", name: "page.html", mime: "application/octet-stream", caption: null }),
      new TextEncoder().encode("<b>hi</b>"),
    );
    await tick();
    const frame = document.querySelector<HTMLIFrameElement>("#shelf-viewer-html");
    expect(frame?.hidden).toBe(false);
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.getAttribute("src")).toMatch(/^blob:/);
    expect(document.querySelector<HTMLElement>("#shelf-viewer-card")?.hidden).toBe(true);
  });
});

describe("viewer auto-run", () => {
  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it("runs an owner file on open and closes over a blocked frame", async () => {
    const onClose = vi.fn();
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const viewer = new ShelfViewer({
      ensure: () => {},
      blobUrl: () => "blob:run",
      blob: () =>
        new Blob(["<!doctype html><p>hi</p><script>document.title = 'x'</script>"], {
          type: "text/html",
        }),
      pin: () => {},
      unpin: () => {},
      canAutoRun: () => true,
      onClose,
      onDelete: null,
      isDeletePending: () => false,
    });
    viewer.open(
      [shelfItem({ file_id: "h", name: "page.html", mime: "text/html", caption: null })],
      0,
      parent,
    );
    await tick();
    await tick();
    const frame = document.querySelector<HTMLIFrameElement>("#shelf-viewer-run-frame");
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(document.querySelector<HTMLButtonElement>("#shelf-viewer-run")?.textContent).toBe(
      "Disable JS",
    );
    // The page blocks its frame: closing still takes the viewer down.
    Object.defineProperty(frame as HTMLIFrameElement, "contentWindow", {
      value: null,
      configurable: true,
    });
    viewer.close();
    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(document.querySelector("#shelf-viewer-run-frame")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("shelf surfaces", () => {
  it("hides every Files tab until hello carries the feature", () => {
    localStorage.removeItem(HOME_TAB_KEY);
    const { root, sessions, shelf, shell, sent } = shellHarness();
    sessions.replace([session("s1", "build")]);
    // No hello yet: the browser sends no shelf frame at all.
    expect(sent).toHaveLength(0);
    // A hello without "shelf" changes nothing either.
    shelf.handleHello([]);
    expect(sent).toHaveLength(0);

    shell.showSessions();
    expect(root.querySelector("#host-shelf-row")).toBeNull();
    expect(root.querySelector('[data-tab="files"]')).toBeNull();

    shell.showSession("s1", "build");
    // No Files button and a hidden Files tab: nothing to open.
    expect(root.querySelector("#session-files")).toBeNull();
    expect(root.querySelector<HTMLElement>("#pane-tab-files")?.hidden).toBe(true);
    expect(root.querySelector('[data-sheet="shelf"]')).toBeNull();
  });

  it("counts unseen files on the Files tab and clears it when the page shows", () => {
    // The Files tab is the phone layout: the test window reports a wide
    // viewport with a fine pointer, which would hide the tab switch for
    // the computer column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    localStorage.removeItem(HOME_TAB_KEY);
    const { root, sessions, shelf, shell } = shellHarness();
    shelf.handleHello(["shelf"]);
    // The host's first list ends the connecting stage: the tabs need it.
    sessions.replace([]);
    shell.showSessions();
    const tab = root.querySelector<HTMLButtonElement>('[data-tab="files"]');
    expect(tab).not.toBeNull();
    const badge = (): HTMLElement | null => root.querySelector<HTMLElement>("#home-files-badge");
    expect(badge()?.hidden).toBe(true);

    shelf.handleAdded(shelfItem({ file_id: "f1" }));
    shelf.handleAdded(shelfItem({ file_id: "f2" }));
    expect(badge()?.hidden).toBe(false);
    expect(badge()?.textContent).toBe("2");

    // Looking at the shelf marks everything on it as seen.
    tab?.click();
    expect(root.querySelector(".shelf-page")).not.toBeNull();
    expect(root.querySelector('[data-sheet="shelf"]')).toBeNull();
    expect(badge()?.hidden).toBe(true);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(2);

    // An arrival while the page shows is already on screen.
    shelf.handleAdded(shelfItem({ file_id: "f3" }));
    expect(badge()?.hidden).toBe(true);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(3);
    root.querySelector<HTMLButtonElement>('[data-tab="sessions"]')?.click();
  });

  it("revokes a removed file's bytes and refetches a re-added id", () => {
    const { root, shelf, sent } = shellHarness();
    const revoked: string[] = [];
    const spy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation((url: string) => {
        revoked.push(url);
      });
    try {
      shelf.handleHello(["shelf"]);
      shelf.open(root);
      shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
      // The cell is on screen; tapping it asks for the bytes.
      root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
      const frame = (line: string): { t: string; req: string } => JSON.parse(line);
      const gets = () => sent.filter((line) => frame(line).t === "shelf_get");
      expect(gets()).toHaveLength(1);
      shelf.handlePart({
        req: frame(gets()[0] ?? "").req,
        file_id: "f1",
        part: 0,
        data: new Uint8Array([1, 2, 3]),
        last: true,
      });
      expect(revoked).toHaveLength(0);

      // The host takes the file back: its url dies with it.
      shelf.handleRemoved("f1");
      expect(revoked).toHaveLength(1);
      expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);

      // A new file wearing the same id is fetched again, never stale.
      shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
      root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
      expect(gets()).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("renders a caption carrying markup as plain text", () => {
    const { root, shelf } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    const caption = `<script>alert("pwn")</script> & friends`;
    shelf.handleList({
      req: null,
      id: "s1",
      items: [shelfItem({ caption })],
    });

    const cell = root.querySelector(".shelf-cell");
    expect(cell).not.toBeNull();
    expect(cell?.textContent).toContain(caption);
    expect(cell?.querySelector("script")).toBeNull();
    expect(root.querySelector(".sheet script")).toBeNull();
    expect(cell?.getAttribute("title")).toBe("gradient.png");
    expect(cell?.querySelector("img")?.getAttribute("src")).toBeNull();
    // The name and the caption are text, and only text.
    expect(cell?.querySelector(".shelf-caption")?.textContent).toBe(caption);
  });

  it("gives every file row separate labelled Send and Delete buttons, never Download", () => {
    const { root, shelf } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    const holder = root.querySelector<HTMLElement>('.shelf-item[data-file-id="f1"]');
    expect(holder).not.toBeNull();
    // The thumbnail stays at the left of the row, where the shelf work's
    // HTML thumbnail will also draw.
    expect(
      holder?.querySelector(".shelf-cell")?.firstElementChild?.classList.contains("shelf-thumb"),
    ).toBe(true);
    // Download lives in the viewer now, never in the row.
    expect(holder?.querySelector(".shelf-download")).toBeNull();
    // Send is its own button with its own name, hidden with no session.
    const send = holder?.querySelector<HTMLButtonElement>("button.shelf-send");
    expect(send?.type).toBe("button");
    expect(send?.hidden).toBe(true);
    expect(send?.querySelector("svg")).not.toBeNull();
    expect(send?.getAttribute("title")).toBe("Send gradient.png to session");
    expect(send?.getAttribute("aria-label")).toBe("Send gradient.png to session");
    // Delete is its own button with its own name: never the send tap.
    const del = holder?.querySelector<HTMLButtonElement>("button.shelf-del");
    expect(del?.type).toBe("button");
    expect(del?.querySelector("svg")).not.toBeNull();
    expect(del?.innerHTML).toContain("M3 6h18");
    expect(del?.getAttribute("title")).toBe("Delete gradient.png");
    expect(del?.getAttribute("aria-label")).toBe("Delete gradient.png");
  });

  it("opens one union page from the home tab and the session pane", () => {
    // The session Files pane is the phone layout: the test window reports
    // a wide viewport with a fine pointer, which would dock it in the
    // computer panel beside the terminal instead of switching panes.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: fine)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    localStorage.removeItem(HOME_TAB_KEY);
    const { root, sessions, shelf, shell, sent } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    expect(sent.map((frame) => (JSON.parse(frame) as { t: string }).t)).toEqual([
      "shelf_list",
      "shelf_list",
    ]);
    shell.showSessions();
    // The tab is up before any reply lands; the list pane is not a row.
    expect(root.querySelector("#host-shelf-row")).toBeNull();
    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();

    shelf.handleList({
      req: null,
      id: null,
      items: [shelfItem({ file_id: "h1", session_id: null, name: "host-mark.png" })],
    });
    shelf.handleList({
      req: null,
      id: "s1",
      items: [shelfItem({ file_id: "f1" }), shelfItem({ file_id: "f2" })],
    });
    // No per-row counts under a union.
    expect(root.querySelector(".session-files")).toBeNull();
    expect(root.querySelector(".session-files-count")).toBeNull();

    // The home tab opens the union as a page: the host file beside the session's.
    root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    expect(root.querySelector('[data-sheet="shelf"]')).toBeNull();
    expect(root.querySelector(".shelf-page")).not.toBeNull();
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(3);
    root.querySelector<HTMLButtonElement>('[data-tab="sessions"]')?.click();

    // The session's Files pane opens the same union page, no sheet either.
    shell.showSession("s1", "build");
    expect(root.querySelector<HTMLElement>("#pane-tab-files")?.hidden).toBe(false);
    root.querySelector<HTMLElement>("#pane-tab-files")?.click();
    expect(root.querySelector('[data-sheet="shelf"]')).toBeNull();
    expect(root.querySelector("#files-pane .shelf-page")).not.toBeNull();
    expect(root.querySelectorAll("#files-pane .shelf-cell")).toHaveLength(3);
  });
});

describe("union shelf", () => {
  /** The union never deletes: no shelf_delete frame leaves the browser. */
  const noDeleteTraffic = (sent: string[]): void => {
    for (const line of sent) {
      expect((JSON.parse(line) as { t: string }).t).not.toBe("shelf_delete");
    }
  };

  it("merges host and session shelves newest first, deduped by file_id", () => {
    const { root, sessions, shelf, sent } = shellHarness();
    sessions.replace([session("s1", "build"), session("s2", "docs")]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({
      req: null,
      id: null,
      items: [shelfItem({ file_id: "h1", session_id: null, name: "host.png", created_at: 1793100000_000 })],
    });
    shelf.handleList({
      req: null,
      id: "s1",
      items: [
        shelfItem({ file_id: "dup", name: "dup-s1.png", created_at: 1793100060_000 }),
        shelfItem({ file_id: "s1-old", name: "s1-old.png", created_at: 1793099940_000 }),
      ],
    });
    shelf.handleList({
      req: null,
      id: "s2",
      items: [
        shelfItem({ file_id: "dup", session_id: "s2", name: "dup-s2.png", created_at: 1793100120_000 }),
        shelfItem({ file_id: "s2-new", session_id: "s2", name: "s2-new.png", created_at: 1793100180_000 }),
      ],
    });
    shelf.open(root);
    const titles = [...root.querySelectorAll(".shelf-cell")].map((cell) =>
      cell.getAttribute("title"),
    );
    // One row per file_id — the first shelf's copy wins — newest first.
    expect(titles).toEqual(["s2-new.png", "dup-s1.png", "host.png", "s1-old.png"]);
    noDeleteTraffic(sent);
  });

  it("opens the sheet at the newest file and steps arrows in list order", () => {
    const { root, sessions, shelf, sent } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [
        shelfItem({ file_id: "old", name: "old.png", created_at: 1793099940_000 }),
        shelfItem({ file_id: "new", name: "new.png", created_at: 1793100180_000 }),
      ],
    });
    shelf.open(root);
    const grid = root.querySelector<HTMLElement>(".shelf-sections");
    expect(grid).not.toBeNull();
    // Opening shows the top of the newest-first list.
    expect(grid?.scrollTop).toBe(0);
    const cells = [...root.querySelectorAll<HTMLButtonElement>(".shelf-cell")];
    expect(cells.map((cell) => cell.getAttribute("title"))).toEqual(["new.png", "old.png"]);
    // Arrow keys step through the same newest-first order.
    cells[0]?.click();
    expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("1 / 2");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("2 / 2");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(document.querySelector<HTMLElement>("#shelf-count")?.textContent).toBe("1 / 2");
    noDeleteTraffic(sent);
  });

  it("shows nothing from a terminal shelf the bridge never sends", () => {
    const { root, sessions, shelf, sent } = shellHarness();
    sessions.replace([
      session("s1", "build"),
      { ...session("t1", "shell"), kind: "terminal", cli: "", model: "" },
    ]);
    shelf.handleHello(["shelf"]);
    // The prefetch still asks every shelf, terminals included.
    expect(
      sent.map((frame) => (JSON.parse(frame) as { t: string; id?: string }).id ?? null),
    ).toEqual([null, "s1", "t1"]);
    // The bridge answers the terminal's shelf_list with no items.
    shelf.handleList({ req: null, id: "t1", items: [] });
    shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1" })] });
    shelf.handleList({
      req: null,
      id: null,
      items: [shelfItem({ file_id: "h1", session_id: null, name: "host.png" })],
    });
    shelf.open(root);
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(2);
    expect(root.querySelector('.shelf-cell[title="terminal-note.txt"]')).toBeNull();
    noDeleteTraffic(sent);
  });

  it("badges the total unseen on the home tab and the session tab", () => {
    // The Files tab is the phone layout: the test window reports a wide
    // viewport with a fine pointer, which would hide the tab switch for
    // the computer column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    localStorage.removeItem(HOME_TAB_KEY);
    const { root, sessions, shelf, shell, sent } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleAdded(shelfItem({ file_id: "h1", session_id: null }));
    shelf.handleAdded(shelfItem({ file_id: "f1" }));
    shelf.handleAdded(shelfItem({ file_id: "f2", session_id: "s2" }));
    expect(shelf.unseenTotal()).toBe(3);

    shell.showSessions();
    const homeBadge = root.querySelector<HTMLElement>("#home-files-badge");
    expect(homeBadge?.hidden).toBe(false);
    expect(homeBadge?.textContent).toBe("3");

    shell.showSession("s1", "build");
    const paneBadge = root.querySelector<HTMLElement>("#pane-files-badge");
    expect(paneBadge?.hidden).toBe(false);
    expect(paneBadge?.textContent).toBe("3");
    noDeleteTraffic(sent);
  });

  it("marks every shelf seen when a Files page shows", () => {
    // The Files tab is the phone layout: the test window reports a wide
    // viewport with a fine pointer, which would hide the tab switch for
    // the computer column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    localStorage.removeItem(HOME_TAB_KEY);
    const { root, sessions, shelf, shell, sent } = shellHarness();
    sessions.replace([session("s1", "build")]);
    shelf.handleHello(["shelf"]);
    shelf.handleAdded(shelfItem({ file_id: "h1", session_id: null }));
    shelf.handleAdded(shelfItem({ file_id: "f1" }));
    shell.showSessions();
    expect(root.querySelector<HTMLElement>("#home-files-badge")?.hidden).toBe(false);

    root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    expect(root.querySelector(".shelf-page")).not.toBeNull();
    expect(shelf.unseenTotal()).toBe(0);
    expect(root.querySelector<HTMLElement>("#home-files-badge")?.hidden).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-tab="sessions"]')?.click();

    shell.showSession("s1", "build");
    expect(root.querySelector<HTMLElement>("#pane-files-badge")?.hidden).toBe(true);
    noDeleteTraffic(sent);
  });

  it("keeps the Files tab up at zero files, beside the empty note", () => {
    // The Files tab is the phone layout: the test window reports a wide
    // viewport with a fine pointer, which would hide the tab switch for
    // the computer column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    localStorage.removeItem(HOME_TAB_KEY);
    const { root, sessions, shelf, shell, sent } = shellHarness();
    sessions.replace([]);
    shelf.handleHello(["shelf"]);
    shell.showSessions();
    // Zero sessions and zero files: the tab stays and the empty note.
    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();
    expect(root.querySelector<HTMLElement>("#home-files-badge")?.hidden).toBe(true);
    expect(root.querySelector("p.empty")?.textContent).toBe("No sessions on this host.");

    sessions.replace([session("s1", "build")]);
    expect(root.querySelector('[data-tab="files"]')).not.toBeNull();
    expect(root.querySelector("p.empty")).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    expect(root.querySelector(".shelf-page")).not.toBeNull();
    expect(root.querySelectorAll(".shelf-cell")).toHaveLength(0);
    expect(root.querySelector(".shelf-hive .hive-status")?.textContent).toBe("No files on this shelf yet.");
    root.querySelector<HTMLButtonElement>('[data-tab="sessions"]')?.click();
    noDeleteTraffic(sent);
  });

  it("shows from · age under the viewer caption, like the grid cell", () => {
    const { root, shelf, sent } = shellHarness();
    shelf.handleHello(["shelf"]);
    shelf.open(root);
    shelf.handleList({
      req: null,
      id: "s1",
      items: [shelfItem({ from: "muse", created_at: Date.now() - 90_000 })],
    });
    root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
    expect(document.querySelector("#shelf-viewer")).not.toBeNull();
    expect(document.querySelector<HTMLElement>("#shelf-meta")?.textContent).toBe("muse · 1m ago");
    expect(document.querySelector<HTMLElement>("#shelf-meta")?.textContent).toBe(
      root.querySelector<HTMLElement>(".shelf-meta")?.textContent,
    );
    noDeleteTraffic(sent);
  });
});

describe("viewer download wait", () => {
  function withFakeTimers(body: () => void): void {
    vi.useFakeTimers();
    try {
      body();
    } finally {
      vi.useRealTimers();
    }
  }

  function openDownload(): ShellHarness {
    const harness = shellHarness();
    harness.shelf.handleHello(["shelf"]);
    harness.shelf.open(harness.root);
    harness.shelf.handleList({ req: null, id: "s1", items: [shelfItem({ file_id: "f1", size: 1000 })] });
    harness.root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
    return harness;
  }

  it("leaves nothing pending when the viewer closes before the wait ends", () => {
    withFakeTimers(() => {
      const { shelf } = openDownload();
      shelf.close();
      expect(() => vi.advanceTimersByTime(WAIT_MS * 2)).not.toThrow();
      expect(document.querySelector(".viewer-download-layer")).toBeNull();
      expect(document.querySelector("#shelf-viewer")).toBeNull();
    });
  });

  it("mounts nothing into a host that is not on the page", () => {
    withFakeTimers(() => {
      const host = document.createElement("div");
      new ViewerDownload().start(shelfItem(), host, () => {});
      vi.advanceTimersByTime(WAIT_MS);
      expect(host.children).toHaveLength(0);
    });
  });

  it("shows the loading comb when the download is still open past the wait", () => {
    withFakeTimers(() => {
      const { shelf } = openDownload();
      vi.advanceTimersByTime(WAIT_MS);
      expect(document.querySelector("#shelf-viewer .hive-loading")).not.toBeNull();
      expect(document.querySelector(".viewer-download-layer")).not.toBeNull();
      shelf.close();
    });
  });
});

describe("shelf sections", () => {
  const hooks: ShelfCellHooks = {
    onTap: () => {},
    onSend: () => {},
  };

  function owner(isYours: (item: ShelfItem) => boolean): ShelfGridOwner {
    return {
      blobUrl: () => null,
      isYours,
      onDelete: null,
      isDeletePending: () => false,
      canSend: () => false,
    };
  }

  function titles(sections: HTMLElement[]): (string | null | undefined)[] {
    return sections.map((section) => section.querySelector(".shelf-section-title")?.textContent);
  }

  it("omits the Yours heading when the shelf holds agent files only", () => {
    const sections = renderShelfSections(
      owner(() => false),
      [shelfItem({ file_id: "a", name: "a.png" }), shelfItem({ file_id: "b", name: "b.png" })],
      hooks,
    );
    expect(titles(sections)).toEqual(["From agent"]);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.querySelectorAll(".shelf-cell")).toHaveLength(2);
  });

  it("shows the Yours heading when the owner has a file of their own", () => {
    const sections = renderShelfSections(
      owner((item) => item.file_id === "mine"),
      [shelfItem({ file_id: "a", name: "a.png" }), shelfItem({ file_id: "mine", name: "mine.png" })],
      hooks,
    );
    expect(titles(sections)).toEqual(["From agent", "Yours"]);
    expect(sections).toHaveLength(2);
  });
});
