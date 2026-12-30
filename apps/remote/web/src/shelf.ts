// SPDX-License-Identifier: Apache-2.0
// The session shelf's Files sheet: a thumbnail grid over the union shelf in
// the shared modal sheet, two columns on a phone and four from 900 px. A
// cell opens the full-screen viewer (shelf-viewer.ts).
// Names and captions go in as text nodes, so no caption can become markup.
// The data half lives in shelf-store.ts, the controller in
// shelf-controller.ts and the delete controls in shelf-delete.ts.

import type { ShelfItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import { Sheet } from "./sheet.js";
import { extensionLabel, previewKind } from "./preview.js";
import { ShelfDeleteUi, createCellDelete, metaLine } from "./shelf-delete.js";
import type { DeleteSource, ViewerCurrent } from "./shelf-delete.js";
import { captureAnchor, restoreAnchor, scrollerOf } from "./shelf-anchor.js";
import { mountHtmlThumb, shouldFetchHtmlThumb } from "./shelf-html-thumb.js";
import {
  buildOrderButton,
  orderShelfItems,
  saveShelfOrder,
  storedShelfOrder,
  syncOrderButton,
} from "./shelf-order.js";
import type { ShelfOrder } from "./shelf-order.js";
import { ShelfViewer } from "./shelf-viewer.js";
import { syncEmptyShelfHive } from "./hive-empty-shelf.js";
import type { HiveLoadingHandle } from "./hive-loading.js";

export interface SheetOwner {
  items: () => ShelfItem[];
  ensure: (item: ShelfItem) => void;
  requestAll: () => void;
  markSeen: () => void;
  blobUrl: (fileId: string) => string | null;
  blob: (fileId: string) => Blob | null;
  /** Keep the viewed file's url alive while the viewer shows it. */
  pin?: (fileId: string) => void;
  unpin?: (fileId: string) => void;
  /** True for a file this device uploaded on this connection. */
  isYours: (item: ShelfItem) => boolean;
  onDelete: ((item: ShelfItem, source: DeleteSource) => void) | null;
  onClosed: () => void;
}

/** The grid's read side: everything a cell paints without owning state. */
export interface ShelfGridOwner {
  blobUrl: (fileId: string) => string | null;
  isYours: (item: ShelfItem) => boolean;
  onDelete: ((item: ShelfItem, source: DeleteSource) => void) | null;
  isDeletePending: (fileId: string) => boolean;
}

/** What a grid cell does: the sheet and the page open their own viewer. */
export interface ShelfCellHooks {
  onTap: (item: ShelfItem) => void;
  onDownload: (item: ShelfItem, ev: Event) => void;
}

/** The sheet's two layouts: thumbnails, or one row per file. */
export type ShelfViewMode = "mosaic" | "list";

/** The localStorage key the layout toggle persists under. */
export const SHELF_VIEW_KEY = "shelf-view";

/** Files at or under this size are fetched eagerly for local preview. */
export const EAGER_PREVIEW_BYTES = 256 * 1024;

/** Without a user action, only images, small files and HTML thumbnails come down. */
function shouldAutoFetch(item: ShelfItem): boolean {
  return (
    previewKind(item.mime, item.name) === "image" ||
    item.size <= EAGER_PREVIEW_BYTES ||
    shouldFetchHtmlThumb(item)
  );
}

export function storedViewMode(): ShelfViewMode {
  try {
    return globalThis.localStorage?.getItem(SHELF_VIEW_KEY) === "list" ? "list" : "mosaic";
  } catch {
    return "mosaic";
  }
}

/** One direction of the transfer, with its own heading, in the order given. */
export function buildShelfSection(
  owner: ShelfGridOwner,
  title: string,
  items: ShelfItem[],
  hooks: ShelfCellHooks,
): HTMLElement {
  const section = document.createElement("section");
  section.className = "shelf-section";
  const heading = document.createElement("h3");
  heading.className = "shelf-section-title";
  heading.textContent = title;
  const grid = document.createElement("div");
  grid.className = "shelf-grid";
  for (const item of items) {
    grid.append(buildShelfCell(owner, item, hooks));
  }
  section.append(heading, grid);
  return section;
}

/** The union as sections: Yours and From agent. A section with no files
 * is left out entirely, so the "Yours" heading never stands over nothing. */
export function renderShelfSections(owner: ShelfGridOwner, items: ShelfItem[], hooks: ShelfCellHooks): HTMLElement[] {
  if (items.length === 0) {
    return [];
  }
  const yours = items.filter((item) => owner.isYours(item));
  const agent = items.filter((item) => !owner.isYours(item));
  const sections: HTMLElement[] = [];
  if (agent.length > 0) {
    sections.push(buildShelfSection(owner, "From agent", agent, hooks));
  }
  if (yours.length > 0) {
    sections.push(buildShelfSection(owner, "Yours", yours, hooks));
  }
  return sections;
}

function buildShelfCell(owner: ShelfGridOwner, item: ShelfItem, hooks: ShelfCellHooks): HTMLElement {
  const holder = document.createElement("div");
  holder.className = "shelf-item";
  holder.dataset.fileId = item.file_id;

  const cell = document.createElement("button");
  cell.type = "button";
  cell.className = "shelf-cell";
  cell.dataset.fileId = item.file_id;
  cell.title = item.name;

  const thumb = document.createElement("span");
  thumb.className = "shelf-thumb";
  const img = document.createElement("img");
  img.alt = item.name;
  const url = owner.blobUrl(item.file_id);
  if (url === null || previewKind(item.mime, item.name) !== "image") {
    img.hidden = true;
  } else {
    img.src = url;
    cell.classList.add("loaded");
  }
  const mark = document.createElement("span");
  mark.className = "shelf-mark";
  mark.textContent = extensionLabel(item.name);
  thumb.append(img, mark);
  // An HTML file small enough to fetch shows the start of its page, in the
  // same isolation as the viewer frame; anything else keeps the icon mark.
  if (url !== null && shouldFetchHtmlThumb(item)) mountHtmlThumb(thumb, cell, url);

  const text = document.createElement("span");
  text.className = "shelf-text";

  const name = document.createElement("span");
  name.className = "shelf-name";
  name.textContent = item.name;
  text.append(name);

  if (item.caption?.trim()) {
    const caption = document.createElement("span");
    caption.className = "shelf-caption";
    caption.textContent = item.caption;
    text.append(caption);
  }

  const meta = document.createElement("span");
  meta.className = "shelf-meta";
  meta.textContent = metaLine(item);
  text.append(meta);

  cell.append(thumb, text);
  cell.addEventListener("click", () => hooks.onTap(item));
  holder.append(cell);

  // Download beside Delete: an icon button with its name on hover and
  // for readers, so a tap on its centre can never land on Delete. The
  // label stays for the phone's boxed control; the computer layout shows
  // the icon only (see session-desktop.css). Both ride one actions row
  // under the cell, outside the thumbnail; the phone keeps Delete as the
  // corner control through absolute positioning (see shelf.css).
  const actions = document.createElement("span");
  actions.className = "shelf-actions";
  const download = document.createElement("a");
  download.className = "shelf-download";
  download.dataset.fileId = item.file_id;
  download.title = `Download ${item.name}`;
  download.setAttribute("aria-label", `Download ${item.name}`);
  download.innerHTML = `${icon("arrowDown")}<span class="shelf-download-label">Download</span>`;
  download.download = item.name;
  if (url !== null) {
    download.href = url;
  }
  download.addEventListener("click", (ev) => hooks.onDownload(item, ev));
  actions.append(download);
  const onDelete = owner.onDelete;
  if (onDelete) {
    actions.append(
      createCellDelete(item, (cellItem) => onDelete(cellItem, "cell"), owner.isDeletePending(item.file_id)),
    );
  }
  holder.append(actions);
  return holder;
}

/** The Files sheet: a thumbnail grid over the union shelf, viewer behind it. */
export class ShelfSheet {
  private readonly owner: SheetOwner;
  private sheet: Sheet | null = null;
  private grid: HTMLElement | null = null;
  /** The comb waits here while the shelf is empty; the status line says so. */
  private emptyHost: HTMLElement | null = null;
  private emptyHive: HiveLoadingHandle | null = null;
  private observer: IntersectionObserver | null = null;
  private ticker: ReturnType<typeof globalThis.setInterval> | null = null;
  private viewer: ShelfViewer | null = null;
  private readonly deleteUi = new ShelfDeleteUi();
  private items: ShelfItem[] = [];
  private sheetFocus: Element | null = null;
  private cellFocus: Element | null = null;
  private readonly pending = new Set<string>();
  private viewMode: ShelfViewMode = "mosaic";
  private viewToggle: HTMLButtonElement | null = null;
  private order: ShelfOrder = "newest";
  private orderButton: HTMLButtonElement | null = null;
  /** The shelf as the store lists it; `items` is this in display order. */
  private source: ShelfItem[] = [];

  constructor(owner: SheetOwner) {
    this.owner = owner;
  }

  get isOpen(): boolean {
    return this.sheet?.isOpen ?? false;
  }

  open(parent: HTMLElement): void {
    this.closeSheet();
    this.viewMode = storedViewMode();
    this.order = storedShelfOrder();
    this.sheetFocus = document.activeElement;
    const sheet = new Sheet({ kind: "shelf", title: "Shelf" }, () => this.onSheetClose());
    const body = sheet.mount(parent);
    const toolbar = document.createElement("div");
    toolbar.className = "shelf-toolbar";
    const controls = document.createElement("div");
    controls.className = "shelf-controls";
    const order = buildOrderButton();
    order.addEventListener("click", () => this.toggleOrder());
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "shelf-view-toggle";
    toggle.addEventListener("click", () => this.toggleView());
    controls.append(order, toggle);
    toolbar.append(controls);
    this.orderButton = order;
    this.viewToggle = toggle;
    const emptyHost = document.createElement("div");
    emptyHost.className = "shelf-hive";
    const grid = document.createElement("div");
    grid.className = "shelf-sections";
    body.append(toolbar, emptyHost, grid);
    this.syncToggle();
    this.syncOrder();
    this.deleteUi.mount(body, grid);
    this.sheet = sheet;
    this.emptyHost = emptyHost;
    this.grid = grid;
    this.source = this.owner.items();
    this.items = orderShelfItems(this.source, this.order);
    this.render();
    // Opening always shows the top of the chosen order: the newest file by default.
    if (this.grid) {
      scrollerOf(this.grid).scrollTop = 0;
    }
    document.addEventListener("keydown", this.onKeydown);
    this.ticker = globalThis.setInterval(() => this.render(), 15000);
    this.owner.markSeen();
    this.owner.requestAll();
  }

  close(): void {
    if (this.viewer) {
      this.viewer.close();
      this.viewer = null;
    }
    this.closeSheet();
  }

  /** A store change: the grid follows the list, badge or not. */
  refresh(items: ShelfItem[]): void {
    this.source = items;
    this.items = orderShelfItems(items, this.order);
    if (this.isOpen) {
      this.render();
    }
  }

  /** Bytes of a file still downloading: the viewer's honeycomb follows. */
  applyDownloadProgress(fileId: string, got: number): void {
    this.viewer?.applyDownloadProgress(fileId, got);
  }

  applyDownloadFailed(fileId: string, text: string): void {
    this.viewer?.applyDownloadFailed(fileId, text);
  }

  applyBlob(fileId: string, url: string): void {
    const item = this.items.find((row) => row.file_id === fileId);
    for (const el of this.grid?.querySelectorAll<HTMLElement>(".shelf-item") ?? []) {
      if (el.dataset.fileId !== fileId) {
        continue;
      }
      if (item && previewKind(item.mime, item.name) === "image") {
        const img = el.querySelector("img");
        if (img) {
          img.src = url;
          img.hidden = false;
          el.querySelector(".shelf-cell")?.classList.add("loaded");
        }
      } else if (item && shouldFetchHtmlThumb(item)) {
        const thumb = el.querySelector(".shelf-thumb");
        const cellEl = el.querySelector(".shelf-cell");
        if (thumb && cellEl) mountHtmlThumb(thumb, cellEl, url);
      }
      const link = el.querySelector<HTMLAnchorElement>(".shelf-download");
      if (link) {
        link.href = url;
        link.download = item?.name ?? link.download;
      }
    }
    if (this.pending.delete(fileId)) {
      for (const link of this.grid?.querySelectorAll<HTMLAnchorElement>(".shelf-download") ?? []) {
        if (link.dataset.fileId === fileId) {
          link.click();
          break;
        }
      }
    }
    this.viewer?.applyBlob(fileId);
  }

  /** A delete started, answered or failed: pending state plus error line. */
  deleteState(fileId: string, pending: boolean, error: string | null): void {
    this.deleteUi.setPending(fileId, pending, this.grid, this.viewer);
    this.deleteUi.showError(error);
  }

  /** What the viewer shows right now, for the delete controller's words. */
  viewerCurrent(): ViewerCurrent | null {
    return this.viewer?.current() ?? null;
  }

  /** A failed delete's error goes into the viewer, if it still shows that file. */
  viewerError(fileId: string, text: string | null): void {
    if (this.viewer?.current()?.fileId === fileId) {
      this.viewer.setError(text);
    }
  }

  closeViewer(): void {
    this.viewer?.close();
  }

  /** A settled delete leaves its word in the list, for a few seconds. */
  showNotice(text: string): void {
    this.deleteUi.showNotice(text);
  }

  /** Flip the layout and remember it for the next open. */
  private toggleView(): void {
    this.viewMode = this.viewMode === "mosaic" ? "list" : "mosaic";
    try {
      globalThis.localStorage?.setItem(SHELF_VIEW_KEY, this.viewMode);
    } catch {
      // A full or blocked store keeps the session's choice only.
    }
    this.syncToggle();
    this.render();
  }

  /** Flip the order, remember it, and go back to the top of the new list. */
  private toggleOrder(): void {
    this.order = this.order === "newest" ? "oldest" : "newest";
    saveShelfOrder(this.order);
    this.items = orderShelfItems(this.source, this.order);
    if (this.grid) {
      scrollerOf(this.grid).scrollTop = 0;
    }
    this.syncOrder();
    this.render();
  }

  private syncOrder(): void {
    if (this.orderButton) {
      syncOrderButton(this.orderButton, this.order);
    }
  }

  private syncToggle(): void {
    const toggle = this.viewToggle;
    if (!toggle) {
      return;
    }
    const list = this.viewMode === "list";
    toggle.textContent = list ? "Mosaic" : "List";
    toggle.setAttribute("aria-pressed", String(list));
    toggle.setAttribute("aria-label", list ? "Show mosaic view" : "Show list view");
  }

  private closeSheet(): void {
    const wasOpen = this.sheet !== null;
    this.viewToggle = null;
    this.orderButton = null;
    document.removeEventListener("keydown", this.onKeydown);
    if (this.ticker !== null) {
      globalThis.clearInterval(this.ticker);
      this.ticker = null;
    }
    this.observer?.disconnect();
    this.observer = null;
    this.sheet?.close();
    this.sheet = null;
    this.grid = null;
    this.emptyHive?.destroy();
    this.emptyHive = null;
    this.emptyHost = null;
    const focus = this.sheetFocus as HTMLElement | null;
    this.sheetFocus = null;
    if (focus && focus.isConnected) {
      focus.focus();
    }
    if (wasOpen) {
      this.owner.onClosed();
    }
  }

  // The sheet's own Esc and × : while the viewer is up they only take
  // the viewer down, so one Escape never closes both surfaces.
  private onSheetClose = (): void => {
    if (this.viewer) {
      this.viewer.close();
      return;
    }
    this.closeSheet();
  };

  private onKeydown = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented) {
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      if (this.viewer) {
        this.viewer.close();
      } else {
        this.closeSheet();
      }
      return;
    }
    if (this.viewer) {
      if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        this.viewer.go(-1);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        this.viewer.go(1);
      }
    }
  };

  /** The comb leaves at the first file and returns when the shelf is empty again. */
  private syncEmptyHive(): void {
    if (this.emptyHost) {
      this.emptyHive = syncEmptyShelfHive(this.emptyHive, this.emptyHost, this.items.length === 0);
    }
  }

  private render(): void {
    const grid = this.grid;
    if (!grid) {
      return;
    }
    grid.classList.toggle("shelf-list", this.viewMode === "list");
    this.syncEmptyHive();
    // A rebuild keeps the cell in view where it was, unless at the top.
    const scroller = scrollerOf(grid);
    const anchor = captureAnchor(scroller, grid);
    grid.replaceChildren();
    this.observer?.disconnect();
    this.observer = null;
    grid.append(...renderShelfSections(this.gridOwner(), this.items, this.cellHooks()));
    restoreAnchor(scroller, grid, anchor);
    this.viewer?.setItems(this.items);
    this.observe();
    // Small files come down before anybody taps them, so the preview is
    // local the moment its cell is — as do HTML files earning a thumbnail.
    for (const item of this.items) {
      if (item.size <= EAGER_PREVIEW_BYTES || shouldFetchHtmlThumb(item)) {
        this.owner.ensure(item);
      }
    }
  }

  /** The grid's read side plus this sheet's tap and download behavior. */
  private gridOwner(): ShelfGridOwner {
    return {
      blobUrl: (fileId) => this.owner.blobUrl(fileId),
      isYours: (item) => this.owner.isYours(item),
      onDelete: this.owner.onDelete,
      isDeletePending: (fileId) => this.deleteUi.isPending(fileId),
    };
  }

  private cellHooks(): ShelfCellHooks {
    return {
      onTap: (item) => this.openViewer(item),
      onDownload: (item, ev) => this.download(item, ev),
    };
  }

  private download(item: ShelfItem, ev: Event): void {
    if (this.owner.blobUrl(item.file_id) !== null) {
      return;
    }
    ev.preventDefault();
    this.pending.add(item.file_id);
    this.owner.ensure(item);
  }

  /** Thumbnails and small files arrive when a cell comes near the viewport. */
  private observe(): void {
    const grid = this.grid;
    if (!grid) {
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      for (const item of this.items) {
        if (shouldAutoFetch(item)) {
          this.owner.ensure(item);
        }
      }
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const cell = entry.target as HTMLElement;
          observer.unobserve(cell);
          const item = this.items.find((row) => row.file_id === cell.dataset.fileId);
          if (item && shouldAutoFetch(item)) {
            this.owner.ensure(item);
          }
        }
      },
      { rootMargin: "240px" },
    );
    this.observer = observer;
    for (const cell of grid.querySelectorAll<HTMLElement>(".shelf-item")) {
      const item = this.items.find((row) => row.file_id === cell.dataset.fileId);
      if (item && shouldAutoFetch(item)) {
        observer.observe(cell);
      }
    }
  }

  private openViewer(item: ShelfItem): void {
    const index = this.items.findIndex((row) => row.file_id === item.file_id);
    if (index < 0) {
      return;
    }
    if (this.viewer) {
      this.viewer.close();
    }
    this.cellFocus = document.activeElement;
    const viewer = new ShelfViewer({
      ensure: this.owner.ensure,
      blobUrl: this.owner.blobUrl,
      blob: this.owner.blob,
      pin: (fileId) => this.owner.pin?.(fileId),
      unpin: (fileId) => this.owner.unpin?.(fileId),
      onDelete: this.owner.onDelete,
      isDeletePending: (fileId) => this.deleteUi.isPending(fileId),
      canAutoRun: (item) => !this.owner.isYours(item),
      onClose: () => {
        if (this.viewer === viewer) {
          this.viewer = null;
        }
        const focus = this.cellFocus as HTMLElement | null;
        this.cellFocus = null;
        if (focus && focus.isConnected) {
          focus.focus();
        }
      },
    });
    this.viewer = viewer;
    this.deleteUi.clearNotice();
    viewer.open(this.items, index, document.body);
  }
}
