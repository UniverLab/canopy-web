// SPDX-License-Identifier: Apache-2.0
// A shelf download a lost connection cut short continues from the first
// part it is missing: shelf_get carries from_part, kept parts are reused,
// and a host that answers from part 0 again (or a file that changed on the
// shelf) is downloaded from the start.

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShelfItem } from "../src/protocol.js";
import { buildShelfGet } from "../src/protocol.js";
import { BUSY_RETRY_MS, BlobLru, ShelfFetcher } from "../src/shelf-store.js";

const PART = 12 * 1024;
const ORIGINAL = (() => {
  const bytes = new Uint8Array(40 * 1024);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = (i * 31 + 7) % 256;
  }
  return bytes;
})();
const COUNT = Math.ceil(ORIGINAL.length / PART);

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "gradient.png",
    mime: "image/png",
    size: ORIGINAL.length,
    caption: null,
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

interface Harness {
  sent: string[];
  blobs: { fileId: string; url: string; bytes: Uint8Array }[];
  fetcher: ShelfFetcher;
}

function harness(): Harness {
  const sent: string[] = [];
  const blobs: Harness["blobs"] = [];
  const lru = new BlobLru();
  const fetcher = new ShelfFetcher({
    send: (data) => {
      sent.push(data);
      return true;
    },
    lru,
    onBlob: (fileId, url, bytes) => blobs.push({ fileId, url, bytes }),
  });
  return { sent, blobs, fetcher };
}

/** The parsed shelf_get request at position `index` of what was sent. */
function getAt(sent: string[], index: number): { req: string; from_part?: number } {
  return JSON.parse(sent[index] ?? "") as { req: string; from_part?: number };
}

/** Deliver parts `from`..`to` (inclusive) of ORIGINAL for one request. */
function deliver(fetcher: ShelfFetcher, req: string, fileId: string, from: number, to: number): void {
  for (let part = from; part <= to; part += 1) {
    fetcher.handlePart({
      req,
      file_id: fileId,
      part,
      data: ORIGINAL.subarray(part * PART, Math.min(ORIGINAL.length, (part + 1) * PART)),
      last: part === COUNT - 1,
    });
  }
}

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("shelf download resume", () => {
  it("continues from the first missing part after a reset and keeps the parts it has", () => {
    const { sent, blobs, fetcher } = harness();
    const target = shelfItem();
    fetcher.ensure(target);
    expect(getAt(sent, 0).from_part).toBeUndefined();
    deliver(fetcher, getAt(sent, 0).req, "f1", 0, 1);
    expect(blobs).toHaveLength(0);

    fetcher.reset();
    fetcher.ensure(target);
    expect(sent).toHaveLength(2);
    const resumed = getAt(sent, 1);
    expect(resumed.from_part).toBe(2);

    deliver(fetcher, resumed.req, "f1", 2, COUNT - 1);
    expect(blobs).toHaveLength(1);
    expect(sha(blobs[0]!.bytes)).toBe(sha(ORIGINAL));
  });

  it("handles a host that answers from part 0 again as a fresh download", () => {
    const { sent, blobs, fetcher } = harness();
    const target = shelfItem();
    fetcher.ensure(target);
    deliver(fetcher, getAt(sent, 0).req, "f1", 0, 1);

    fetcher.reset();
    fetcher.ensure(target);
    const resumed = getAt(sent, 1);
    expect(resumed.from_part).toBe(2);

    // The old host ignores from_part and sends the whole file again.
    deliver(fetcher, resumed.req, "f1", 0, COUNT - 1);
    expect(blobs).toHaveLength(1);
    expect(blobs[0]!.bytes.byteLength).toBe(ORIGINAL.byteLength);
    expect(sha(blobs[0]!.bytes)).toBe(sha(ORIGINAL));
  });

  it("downloads from the start when the file changed on the shelf", () => {
    const { sent, fetcher } = harness();
    fetcher.ensure(shelfItem());
    deliver(fetcher, getAt(sent, 0).req, "f1", 0, 1);

    fetcher.reset();
    fetcher.ensure(shelfItem({ created_at: 1793100999_000 }));
    expect(getAt(sent, 1).from_part).toBeUndefined();
  });

  it("retries a busy reply from the part after the last one received", () => {
    vi.useFakeTimers();
    const { sent, fetcher } = harness();
    fetcher.ensure(shelfItem());
    const first = getAt(sent, 0).req;
    deliver(fetcher, first, "f1", 0, 0);
    fetcher.handleError({ req: first, code: "busy", message: "busy" });

    vi.advanceTimersByTime(BUSY_RETRY_MS);
    expect(sent).toHaveLength(2);
    expect(getAt(sent, 1).from_part).toBe(1);
  });

  it("asks from the start again after the host says not_found", () => {
    const { sent, fetcher } = harness();
    const target = shelfItem();
    fetcher.ensure(target);
    deliver(fetcher, getAt(sent, 0).req, "f1", 0, 0);
    fetcher.reset();
    fetcher.ensure(target);
    expect(getAt(sent, 1).from_part).toBe(1);

    fetcher.handleError({ req: getAt(sent, 1).req, code: "not_found", message: "gone" });
    fetcher.ensure(target);
    expect(sent).toHaveLength(3);
    expect(getAt(sent, 2).from_part).toBeUndefined();
  });

  it("forgets kept parts when the file is removed from the shelf", () => {
    const { sent, fetcher } = harness();
    const target = shelfItem();
    fetcher.ensure(target);
    deliver(fetcher, getAt(sent, 0).req, "f1", 0, 1);
    fetcher.reset();

    fetcher.forget("f1");
    fetcher.ensure(target);
    expect(getAt(sent, 1).from_part).toBeUndefined();
  });

  it("drops every kept part when the shelf is switched off or the user signs out", () => {
    const { sent, fetcher } = harness();
    const target = shelfItem();
    fetcher.ensure(target);
    deliver(fetcher, getAt(sent, 0).req, "f1", 0, 1);
    fetcher.reset();

    fetcher.forget();
    fetcher.ensure(target);
    expect(getAt(sent, 1).from_part).toBeUndefined();
  });
});

describe("shelf_get request", () => {
  it("carries from_part only when resuming past part 0", () => {
    expect(JSON.parse(buildShelfGet("r1", "f9", 2))).toEqual({
      t: "shelf_get",
      req: "r1",
      file_id: "f9",
      from_part: 2,
    });
    expect(JSON.parse(buildShelfGet("r2", "f9", 0))).toEqual({
      t: "shelf_get",
      req: "r2",
      file_id: "f9",
    });
    expect(buildShelfGet("r3", "f9")).toBe(
      JSON.stringify({ t: "shelf_get", req: "r3", file_id: "f9" }),
    );
  });
});
