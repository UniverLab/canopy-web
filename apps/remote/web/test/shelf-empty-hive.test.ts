// SPDX-License-Identifier: Apache-2.0
// The empty shelf's comb: it waits in the grid's place while the shelf and
// its upload tray are empty, leaves at the first upload row or file, and
// returns when the last row is gone.
import { afterEach, describe, expect, it } from "vitest";
import { ShelfPage, type ShelfPageOwner } from "../src/shelf-page.js";
import { ShelfSheet, type SheetOwner } from "../src/shelf.js";
import type { ShelfItem } from "../src/protocol.js";

function owner(): ShelfPageOwner {
  return {
    items: () => [],
    ensure: () => {},
    requestAll: () => {},
    markSeen: () => {},
    blobUrl: () => null,
    blob: () => null,
    isYours: () => false,
    onDelete: null,
    canSend: () => false,
    onSend: null,
    uploadEnabled: () => true,
    startUploads: () => {},
    uploadTarget: () => null,
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("empty shelf comb", () => {
  let page: ShelfPage | null = null;

  afterEach(() => {
    page?.unmount();
    page = null;
    document.body.innerHTML = "";
  });

  it("keeps the comb under an upload row and returns it to a bare shelf", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    page = new ShelfPage(owner());
    page.mount(host);
    const comb = (): Element | null => host.querySelector(".shelf-hive .hive-loading");
    const tray = host.querySelector<HTMLElement>("#upload-tray");
    expect(tray).not.toBeNull();
    expect(comb()).not.toBeNull();

    tray?.append(document.createElement("div"));
    await settle();
    // The row sits above the comb, and the comb stays mounted under it.
    const mounted = comb();
    expect(mounted).not.toBeNull();
    expect(tray?.compareDocumentPosition(mounted as Node) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    tray?.replaceChildren();
    await settle();
    expect(comb()).not.toBeNull();
  });

  it("the Files sheet shows the same comb while it is empty", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const item: ShelfItem = {
      file_id: "f1",
      session_id: "s1",
      name: "gradient.png",
      mime: "image/png",
      size: 4096,
      caption: "",
      from: "muse",
      created_at: 1793100000_000,
    };
    const sheetOwner: SheetOwner = {
      items: () => [],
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
    };
    const sheet = new ShelfSheet(sheetOwner);
    sheet.open(host);
    const status = host.querySelector(".shelf-hive [role='status']");
    expect(status?.textContent).toBe("No files on this shelf yet.");
    sheet.refresh([item]);
    expect(host.querySelector(".shelf-hive .hive-loading")).toBeNull();
    sheet.refresh([]);
    expect(host.querySelector(".shelf-hive .hive-loading")).not.toBeNull();
    sheet.close();
    host.remove();
  });
});
