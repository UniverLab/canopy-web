// SPDX-License-Identifier: Apache-2.0
// The Files shelf's order: newest first by default, one button to flip it,
// the choice remembered on the device, an arriving file keeping the place
// being read, and a viewer that stays on its file. happy-dom does no
// layout, so the arrival test models the grid's rows itself.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShelfItem } from "../src/protocol.js";
import { SHELF_ORDER_KEY, orderShelfItems, saveShelfOrder, storedShelfOrder } from "../src/shelf-order.js";
import { ShelfSheet } from "../src/shelf.js";
import type { SheetOwner } from "../src/shelf.js";
import { ShelfPage } from "../src/shelf-page.js";
import type { ShelfPageOwner } from "../src/shelf-page.js";

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "note.txt",
    mime: "text/plain",
    size: 100,
    caption: "",
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

/** Two files, the older listed first, as the store lists them. */
function twoFiles(): ShelfItem[] {
  return [
    shelfItem({ file_id: "old", name: "old.txt", created_at: 1793099940_000 }),
    shelfItem({ file_id: "new", name: "new.txt", created_at: 1793100180_000 }),
  ];
}

function titles(root: ParentNode): string[] {
  return [...root.querySelectorAll<HTMLElement>(".shelf-cell")].map(
    (cell) => cell.getAttribute("title") ?? "",
  );
}

function orderButton(root: ParentNode): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>(".shelf-order-toggle");
  if (!button) {
    throw new Error("no order button");
  }
  return button;
}

/** Make localStorage throw on every access, as a blocked store does. */
function blockStorage(): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      throw new Error("blocked");
    },
  });
  return () => {
    if (original) {
      Object.defineProperty(globalThis, "localStorage", original);
    }
  };
}

function sheetOwner(items: ShelfItem[]): SheetOwner {
  return {
    items: () => items,
    ensure: vi.fn<(item: ShelfItem) => void>(),
    requestAll: vi.fn<() => void>(),
    markSeen: vi.fn<() => void>(),
    blobUrl: () => null,
    blob: () => null,
    isYours: () => false,
    onDelete: null,
    canSend: () => false,
    onSend: null,
    onClosed: vi.fn<() => void>(),
  };
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.innerHTML = "";
});

describe("orderShelfItems", () => {
  const ids = (items: ShelfItem[]): string[] => items.map((item) => item.file_id);

  it("lists newest first or oldest first", () => {
    const items = twoFiles();
    expect(ids(orderShelfItems(items, "newest"))).toEqual(["new", "old"]);
    expect(ids(orderShelfItems(items, "oldest"))).toEqual(["old", "new"]);
    // The input is left as the store gave it.
    expect(ids(items)).toEqual(["old", "new"]);
  });

  it("breaks equal times by file_id in both orders", () => {
    const same = 1793100000_000;
    const items = [
      shelfItem({ file_id: "b", created_at: same }),
      shelfItem({ file_id: "c", created_at: same }),
      shelfItem({ file_id: "a", created_at: same }),
    ];
    expect(ids(orderShelfItems(items, "newest"))).toEqual(["a", "b", "c"]);
    expect(ids(orderShelfItems(items, "oldest"))).toEqual(["a", "b", "c"]);
  });
});

describe("the remembered order", () => {
  it("reads oldest only for the exact stored value", () => {
    expect(storedShelfOrder()).toBe("newest");
    localStorage.setItem(SHELF_ORDER_KEY, "oldest");
    expect(storedShelfOrder()).toBe("oldest");
    localStorage.setItem(SHELF_ORDER_KEY, "Oldest ");
    expect(storedShelfOrder()).toBe("newest");
  });

  it("falls back to newest and still saves nothing when storage is blocked", () => {
    const restore = blockStorage();
    try {
      expect(storedShelfOrder()).toBe("newest");
      expect(() => saveShelfOrder("oldest")).not.toThrow();
    } finally {
      restore();
    }
  });
});

describe("the sheet's order button", () => {
  it("opens newest first, flips to oldest first and remembers the choice", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const sheet = new ShelfSheet(sheetOwner(twoFiles()));
    sheet.open(root);
    expect(titles(root)).toEqual(["new.txt", "old.txt"]);
    expect(orderButton(root).textContent).toBe("Newest first");
    expect(orderButton(root).getAttribute("aria-label")).toBe("Show oldest first");

    orderButton(root).click();
    expect(titles(root)).toEqual(["old.txt", "new.txt"]);
    expect(orderButton(root).textContent).toBe("Oldest first");
    expect(orderButton(root).getAttribute("aria-label")).toBe("Show newest first");
    expect(localStorage.getItem(SHELF_ORDER_KEY)).toBe("oldest");

    sheet.close();
    sheet.open(root);
    expect(titles(root)).toEqual(["old.txt", "new.txt"]);
    sheet.close();
  });

  it("still flips the order when storage is blocked, for this visit", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const restore = blockStorage();
    try {
      const sheet = new ShelfSheet(sheetOwner(twoFiles()));
      sheet.open(root);
      expect(titles(root)).toEqual(["new.txt", "old.txt"]);
      orderButton(root).click();
      expect(titles(root)).toEqual(["old.txt", "new.txt"]);
      sheet.close();
    } finally {
      restore();
    }
  });

  it("changes the order without asking for any file again", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const owner = sheetOwner(twoFiles());
    const sheet = new ShelfSheet(owner);
    sheet.open(root);
    const ensure = vi.mocked(owner.ensure);
    const requestAll = vi.mocked(owner.requestAll);
    const requested = ensure.mock.calls.map(([item]) => item.file_id);
    requestAll.mockClear();
    ensure.mockClear();

    orderButton(root).click();
    expect(requestAll).not.toHaveBeenCalled();
    for (const [item] of ensure.mock.calls) {
      expect(requested).toContain(item.file_id);
    }
    sheet.close();
  });

  it("keeps the viewer on its file when the order flips", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const sheet = new ShelfSheet(sheetOwner(twoFiles()));
    sheet.open(root);
    // "old" is second in the newest-first list.
    root.querySelectorAll<HTMLButtonElement>(".shelf-cell")[1]?.click();
    expect(document.querySelector("#shelf-count")?.textContent).toBe("2 / 2");

    orderButton(root).click();
    // In oldest first "old" is first, and the viewer is still on it.
    expect(document.querySelector("#shelf-count")?.textContent).toBe("1 / 2");
    sheet.close();
  });
});

describe("arriving files", () => {
  const ROW = 100;

  /** Model rows: each cell is ROW px tall and the grid scrolls past them. */
  function modelLayout(): () => void {
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect");
    const scrollHeight = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(5000);
    const box = (top: number, height: number): DOMRect =>
      ({ top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    Object.defineProperty(Element.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Element): DOMRect {
        if (this.classList.contains("shelf-sections")) {
          return box(0, 1000);
        }
        const grid = this.closest(".shelf-sections");
        if (this.classList.contains("shelf-item") && grid) {
          const index = [...grid.querySelectorAll(".shelf-item")].indexOf(this);
          return box(index * ROW - (grid as HTMLElement).scrollTop, ROW);
        }
        return box(0, 0);
      },
    });
    return () => {
      scrollHeight.mockRestore();
      if (original) {
        Object.defineProperty(Element.prototype, "getBoundingClientRect", original);
      }
    };
  }

  it("keeps the cell being read in place when a newer file arrives", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const many = Array.from({ length: 8 }, (_, i) =>
      shelfItem({ file_id: `f${i}`, name: `f${i}.txt`, created_at: 1793100000_000 + i * 1000 }),
    );
    const sheet = new ShelfSheet(sheetOwner(many));
    const restore = modelLayout();
    try {
      sheet.open(root);
      const grid = root.querySelector<HTMLElement>(".shelf-sections");
      if (!grid) {
        throw new Error("no grid");
      }
      // Newest first: f7 is row 0 and f5 is row 2. Read from 250 px down.
      grid.scrollTop = 250;
      sheet.refresh([...many, shelfItem({ file_id: "fresh", name: "fresh.txt", created_at: 1793200000_000 })]);
      // "f5" sat 50 px above the top of the view; it is now row 3 and the
      // view moved 100 px down with the arrival, so the same cell stays put.
      expect(grid.scrollTop).toBe(350);
      expect(titles(root)[0]).toBe("fresh.txt");
    } finally {
      restore();
      sheet.close();
    }
  });

  it("leaves the list at the top alone when a file arrives", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const sheet = new ShelfSheet(sheetOwner(twoFiles()));
    const restore = modelLayout();
    try {
      sheet.open(root);
      const grid = root.querySelector<HTMLElement>(".shelf-sections");
      sheet.refresh([...twoFiles(), shelfItem({ file_id: "fresh", name: "fresh.txt", created_at: 1793200000_000 })]);
      expect(grid?.scrollTop).toBe(0);
    } finally {
      restore();
      sheet.close();
    }
  });
});

describe("the Files page's order button", () => {
  function pageOwner(items: ShelfItem[]): ShelfPageOwner {
    return {
      items: () => items,
      ensure: vi.fn<(item: ShelfItem) => void>(),
      requestAll: vi.fn<() => void>(),
      markSeen: vi.fn<() => void>(),
      blobUrl: () => null,
      blob: () => null,
      isYours: () => false,
      onDelete: null,
      canSend: () => false,
      onSend: null,
      uploadEnabled: () => false,
      startUploads: vi.fn<(files: File[], target: string | null) => void>(),
      uploadTarget: () => null,
    };
  }

  it("opens newest first, flips the order and keeps the choice", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const page = new ShelfPage(pageOwner(twoFiles()));
    page.mount(root);
    expect(titles(root)).toEqual(["new.txt", "old.txt"]);
    orderButton(root).click();
    expect(titles(root)).toEqual(["old.txt", "new.txt"]);
    expect(localStorage.getItem(SHELF_ORDER_KEY)).toBe("oldest");
    page.unmount();
  });
});
