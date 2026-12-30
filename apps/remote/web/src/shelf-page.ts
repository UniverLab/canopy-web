// SPDX-License-Identifier: Apache-2.0
// The Files page: the same thumbnail grid and viewer the Files sheet
// shows, mounted as a page of its own — on the home route beside the
// session and graphs lists, and in the session view as the third swipe
// pane. No Sheet: the toolbar, the empty comb and the sections render
// straight into the host, reusing the sheet's section, cell and viewer
// builders. The upload tray below the toolbar is the session view's own
// (mountUploads owns its element); this page only carries the grid.

import "./files-toolbar.css";
import type { ShelfItem } from "./protocol.js";
import { previewKind } from "./preview.js";
import { mountHtmlThumb, shouldFetchHtmlThumb } from "./shelf-html-thumb.js";
import { ShelfDeleteUi } from "./shelf-delete.js";
import { syncEmptyShelfHive } from "./hive-empty-shelf.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import type { DeleteSource, ViewerCurrent } from "./shelf-delete.js";
import {
  EAGER_PREVIEW_BYTES,
  SHELF_VIEW_KEY,
  renderShelfSections,
  storedViewMode,
} from "./shelf.js";
import type { ShelfGridOwner, ShelfViewMode } from "./shelf.js";
import { captureAnchor, restoreAnchor, scrollerOf } from "./shelf-anchor.js";
import {
  buildOrderButton,
  orderShelfItems,
  saveShelfOrder,
  storedShelfOrder,
  syncOrderButton,
} from "./shelf-order.js";
import type { ShelfOrder } from "./shelf-order.js";
import { ShelfViewer } from "./shelf-viewer.js";
import type { ShelfAttach } from "./shelf-viewer-attach.js";

/** What the page needs: the sheet owner's read side, without the sheet. */
export interface ShelfPageOwner {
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
  /** The upload button shows only while the host takes uploads. */
  uploadEnabled: () => boolean;
  startUploads: (files: File[], target: string | null) => void;
  /** The shelf an upload from this page targets: a session, or the host. */
  uploadTarget: () => string | null;
  /** Offers "Attach to session" in the viewer; absent on the home page. */
  attach?: ShelfAttach;
}

/** The Files page: the union shelf as a page, with the sheet's viewer. */
export class ShelfPage {
  private readonly owner: ShelfPageOwner;
  private readonly deleteUi = new ShelfDeleteUi();
  private host: HTMLElement | null = null;
  private grid: HTMLElement | null = null;
  /** The comb shown in place of the grid while the shelf has no files. */
  private emptyHost: HTMLElement | null = null;
  private emptyHive: HiveLoadingHandle | null = null;
  /** Watches the upload tray: a row there counts as a file for the comb. */
  private trayObserver: MutationObserver | null = null;
  private toolbar: HTMLElement | null = null;
  private tray: HTMLElement | null = null;
  private observer: IntersectionObserver | null = null;
  private ticker: ReturnType<typeof globalThis.setInterval> | null = null;
  private viewer: ShelfViewer | null = null;
  private items: ShelfItem[] = [];
  private cellFocus: Element | null = null;
  private readonly pending = new Set<string>();
  private viewMode: ShelfViewMode = "mosaic";
  private viewToggle: HTMLButtonElement | null = null;
  private uploadInput: HTMLInputElement | null = null;
  private order: ShelfOrder = "newest";
  private orderButton: HTMLButtonElement | null = null;
  /** The shelf as the store lists it; `items` is this in display order. */
  private source: ShelfItem[] = [];

  constructor(owner: ShelfPageOwner) {
    this.owner = owner;
  }

  get isMounted(): boolean {
    return this.host !== null;
  }

  /** The upload tray the shell's mountUploads fills below the toolbar. */
  get trayElement(): HTMLElement | null {
    return this.tray;
  }

  mount(host: HTMLElement): void {
    this.unmount();
    this.viewMode = storedViewMode();
    this.order = storedShelfOrder();
    this.source = this.owner.items();
    this.items = orderShelfItems(this.source, this.order);
    const page = document.createElement("div");
    page.className = "shelf-page";
    const toolbar = document.createElement("div");
    toolbar.className = "shelf-toolbar";
    const upload = document.createElement("button");
    upload.type = "button";
    upload.className = "shelf-upload";
    upload.textContent = "Upload";
    upload.setAttribute("aria-label", "Upload files");
    upload.hidden = !this.owner.uploadEnabled();
    upload.addEventListener("click", () => this.uploadInput?.click());
    const controls = document.createElement("div");
    controls.className = "shelf-controls";
    const order = buildOrderButton();
    order.addEventListener("click", () => this.toggleOrder());
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "shelf-view-toggle";
    toggle.addEventListener("click", () => this.toggleView());
    controls.append(order, toggle);
    toolbar.append(upload, controls);
    const tray = document.createElement("div");
    tray.className = "upload-tray";
    tray.id = "upload-tray";
    tray.hidden = true;
    const emptyHost = document.createElement("div");
    emptyHost.className = "shelf-hive";
    const grid = document.createElement("div");
    grid.className = "shelf-sections";
    page.append(toolbar, tray, emptyHost, grid);
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.hidden = true;
    input.setAttribute("aria-label", "Choose files to upload");
    input.addEventListener("change", () => {
      const files = input.files === null ? [] : Array.from(input.files);
      input.value = "";
      if (files.length > 0) {
        this.owner.startUploads(files, this.owner.uploadTarget());
      }
    });
    page.append(input);
    this.deleteUi.mount(page, grid);
    host.append(page);
    this.host = page;
    this.toolbar = toolbar;
    this.tray = tray;
    this.emptyHost = emptyHost;
    this.grid = grid;
    this.viewToggle = toggle;
    this.orderButton = order;
    this.uploadInput = input;
    this.syncOrder();
    this.render();
    this.trayObserver = new MutationObserver(() => this.syncEmptyHive());
    this.trayObserver.observe(tray, { childList: true });
    document.addEventListener("keydown", this.onKeydown);
    this.ticker = globalThis.setInterval(() => this.render(), 15000);
    // Mounting is not showing: the shell marks seen through
    // setPageVisible only when the Files pane itself shows.
    this.owner.requestAll();
  }

  unmount(): void {
    if (this.viewer) {
      this.viewer.close();
      this.viewer = null;
    }
    document.removeEventListener("keydown", this.onKeydown);
    if (this.ticker !== null) {
      globalThis.clearInterval(this.ticker);
      this.ticker = null;
    }
    this.observer?.disconnect();
    this.observer = null;
    this.trayObserver?.disconnect();
    this.trayObserver = null;
    this.host?.remove();
    this.host = null;
    this.grid = null;
    this.emptyHive?.destroy();
    this.emptyHive = null;
    this.emptyHost = null;
    this.toolbar = null;
    this.tray = null;
    this.viewToggle = null;
    this.orderButton = null;
    this.uploadInput = null;
    this.pending.clear();
  }

  /** A store change: the grid follows the list while mounted. */
  refresh(items: ShelfItem[]): void {
    this.source = items;
    this.items = orderShelfItems(items, this.order);
    if (this.isMounted) {
      this.render();
      this.syncUploadButton();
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

  /** Opens the viewer on a file this page lists; false when it does not. */
  openById(fileId: string): boolean {
    const item = this.items.find((row) => row.file_id === fileId);
    if (item === undefined) {
      return false;
    }
    this.openViewer(item);
    return true;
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

  /** Flip the layout and remember it for the next mount. */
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

  private syncUploadButton(): void {
    const toolbar = this.toolbar;
    if (!toolbar) {
      return;
    }
    const upload = toolbar.querySelector<HTMLButtonElement>(".shelf-upload");
    if (upload) {
      upload.hidden = !this.owner.uploadEnabled();
    }
  }

  private onKeydown = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented || !this.viewer) {
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.viewer.close();
      return;
    }
    if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      this.viewer.go(-1);
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      this.viewer.go(1);
    }
  };

  /** The comb waits in the grid's place while the shelf and its tray are empty. */
  private syncEmptyHive(): void {
    const host = this.emptyHost;
    if (!host) {
      return;
    }
    // The comb leaves at the first file, and returns when the last file is
    // gone. Upload rows sit above it in the tray and never dissolve it.
    const none = this.items.length === 0;
    this.emptyHive = syncEmptyShelfHive(this.emptyHive, host, none);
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
    grid.append(
      ...renderShelfSections(this.gridOwner(), this.items, {
        onTap: (item) => this.openViewer(item),
        onDownload: (item, ev) => this.download(item, ev),
      }),
    );
    restoreAnchor(scroller, grid, anchor);
    this.syncToggle();
    this.viewer?.setItems(this.items);
    this.observe();
    for (const item of this.items) {
      if (item.size <= EAGER_PREVIEW_BYTES || shouldFetchHtmlThumb(item)) {
        this.owner.ensure(item);
      }
    }
  }

  private gridOwner(): ShelfGridOwner {
    return {
      blobUrl: (fileId) => this.owner.blobUrl(fileId),
      isYours: (item) => this.owner.isYours(item),
      onDelete: this.owner.onDelete,
      isDeletePending: (fileId) => this.deleteUi.isPending(fileId),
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
        if (
          previewKind(item.mime, item.name) === "image" ||
          item.size <= EAGER_PREVIEW_BYTES ||
          shouldFetchHtmlThumb(item)
        ) {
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
          if (
            item &&
            (previewKind(item.mime, item.name) === "image" ||
              item.size <= EAGER_PREVIEW_BYTES ||
              shouldFetchHtmlThumb(item))
          ) {
            this.owner.ensure(item);
          }
        }
      },
      { rootMargin: "240px" },
    );
    this.observer = observer;
    for (const cell of grid.querySelectorAll<HTMLElement>(".shelf-item")) {
      const item = this.items.find((row) => row.file_id === cell.dataset.fileId);
      if (
        item &&
        (previewKind(item.mime, item.name) === "image" ||
          item.size <= EAGER_PREVIEW_BYTES ||
          shouldFetchHtmlThumb(item))
      ) {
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
      attach: this.owner.attach,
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
