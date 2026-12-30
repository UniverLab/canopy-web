// SPDX-License-Identifier: Apache-2.0
// A file opened in the viewer while it downloads: the honeycomb follows the
// real byte count, a resume starts above zero, a failure stalls the comb
// with a Retry, a file ready within 150 ms (or already on the device) never
// shows the comb, and closing half way leaves nothing behind.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplyError, ShelfItem } from "../src/protocol.js";
import { BlobLru, ShelfFetcher } from "../src/shelf-store.js";
import { ShelfViewer } from "../src/shelf-viewer.js";
import { WAIT_MS } from "../src/shelf-viewer-download.js";

const SIZE = 2048;
const PART = 512;
const COUNT = SIZE / PART;

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "a.png",
    mime: "image/png",
    size: SIZE,
    caption: null,
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

function fetcherHarness(): {
  sent: string[];
  progress: [string, number][];
  failed: [string, string][];
  fetcher: ShelfFetcher;
} {
  const sent: string[] = [];
  const progress: [string, number][] = [];
  const failed: [string, string][] = [];
  const fetcher = new ShelfFetcher({
    send: (data) => {
      sent.push(data);
      return true;
    },
    lru: new BlobLru(),
    onBlob: () => undefined,
    onProgress: (fileId, got) => progress.push([fileId, got]),
    onFailed: (fileId, text) => failed.push([fileId, text]),
  });
  return { sent, progress, failed, fetcher };
}

function reqOf(sent: string[], index: number): string {
  return (JSON.parse(sent[index] ?? "") as { req: string }).req;
}

function deliver(fetcher: ShelfFetcher, req: string, from: number, to: number): void {
  for (let part = from; part <= to; part += 1) {
    fetcher.handlePart({
      req,
      file_id: "f1",
      part,
      data: new Uint8Array(PART),
      last: part === COUNT - 1,
    });
  }
}

describe("shelf download progress in the fetcher", () => {
  it("reports the bytes after each part, and never a smaller number", () => {
    const { sent, progress, fetcher } = fetcherHarness();
    fetcher.ensure(shelfItem());
    deliver(fetcher, reqOf(sent, 0), 0, 1);
    expect(progress).toEqual([
      ["f1", PART],
      ["f1", 2 * PART],
    ]);
    const counts = progress.map(([, got]) => got);
    expect([...counts].sort((a, b) => a - b)).toEqual(counts);
  });

  it("a resumed download starts its progress at the part already received", () => {
    const { sent, progress, fetcher } = fetcherHarness();
    fetcher.ensure(shelfItem());
    deliver(fetcher, reqOf(sent, 0), 0, 1);
    progress.length = 0;
    fetcher.reset();
    fetcher.ensure(shelfItem());
    // The kept parts are counted at once, before the host answers again.
    expect(progress).toEqual([["f1", 2 * PART]]);
    expect((JSON.parse(sent[1] ?? "") as { from_part?: number }).from_part).toBe(2);
  });

  it("a file the host cannot find fails with a reason the viewer can show", () => {
    const { sent, failed, fetcher } = fetcherHarness();
    fetcher.ensure(shelfItem());
    const error: ReplyError = { req: reqOf(sent, 0), code: "not_found", message: "gone" };
    fetcher.handleError(error);
    expect(failed).toEqual([["f1", "Couldn't load a.png."]]);
  });

  it("a request the link cannot send fails the file, so the viewer never waits forever", () => {
    const failed: [string, string][] = [];
    const fetcher = new ShelfFetcher({
      send: () => false,
      lru: new BlobLru(),
      onBlob: () => undefined,
      onFailed: (fileId, text) => failed.push([fileId, text]),
    });
    fetcher.ensure(shelfItem());
    expect(failed).toEqual([["f1", "Couldn't load a.png."]]);
  });
});

describe("ShelfViewer while a file downloads", () => {
  let parent: HTMLElement;
  let url: string | null;
  let asked: ShelfItem[];
  let viewer: ShelfViewer;

  function openFile(item: ShelfItem = shelfItem()): void {
    viewer.open([item], 0, parent);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    parent = document.createElement("div");
    document.body.appendChild(parent);
    url = null;
    asked = [];
    viewer = new ShelfViewer({
      ensure: (item) => {
        asked.push(item);
      },
      blobUrl: () => url,
      blob: () => null,
      pin: () => undefined,
      unpin: () => undefined,
      onClose: () => undefined,
      canAutoRun: () => false,
      onDelete: null,
      isDeletePending: () => false,
    });
  });

  afterEach(() => {
    viewer.close();
    parent.remove();
    vi.useRealTimers();
  });

  const hive = (): HTMLElement | null => document.querySelector<HTMLElement>(".hive-loading");

  it("shows the honeycomb once the wait is longer than 150 ms, with the share as aria-valuenow", () => {
    openFile();
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(WAIT_MS);
    expect(hive()).not.toBeNull();
    expect(hive()?.dataset["mode"]).toBe("download");
    viewer.applyDownloadProgress("f1", 512);
    const bar = document.querySelector<HTMLElement>('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("25");
    expect(bar?.textContent).toContain("25%");
  });

  it("a file ready within 150 ms never shows the honeycomb", () => {
    openFile();
    vi.advanceTimersByTime(WAIT_MS - 50);
    url = "blob:a";
    viewer.applyBlob("f1");
    vi.advanceTimersByTime(1000);
    expect(hive()).toBeNull();
  });

  it("a file already on the device never shows the honeycomb", () => {
    url = "blob:a";
    openFile();
    vi.advanceTimersByTime(1000);
    expect(hive()).toBeNull();
    expect(asked).toHaveLength(0);
  });

  it("a failure stalls the comb under its reason, and Retry asks for the file again", () => {
    openFile();
    vi.advanceTimersByTime(WAIT_MS);
    viewer.applyDownloadFailed("f1", "Couldn't load a.png.");
    expect(hive()?.dataset["state"]).toBe("stalled");
    expect(document.body.textContent).toContain("Couldn't load a.png.");
    document.querySelector<HTMLButtonElement>(".viewer-retry")?.click();
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(WAIT_MS);
    expect(hive()?.dataset["state"]).toBeUndefined();
  });

  it("closing half way through leaves no honeycomb and no progress behind", () => {
    openFile();
    vi.advanceTimersByTime(WAIT_MS);
    viewer.applyDownloadProgress("f1", 1024);
    viewer.close();
    expect(hive()).toBeNull();
    expect(document.querySelector(".viewer-download-layer")).toBeNull();
    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
  });
});
