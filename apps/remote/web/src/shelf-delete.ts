// SPDX-License-Identifier: Apache-2.0
// The shelf's delete half: the date helpers the grid and the viewer share
// (moved here intact — shelf.ts sits at the gate's size limit) plus the
// delete controls both surfaces render — a small trash icon on every grid
// cell, a Delete button in the viewer bar, and the one inline error line.
// Names go in as text nodes, like everywhere else on the shelf.

import type { ShelfItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import { labelledButtonHtml } from "./shelf-viewer-bar.js";

/** The `from · age` line under a file's name, in the grid and the viewer. */
export function metaLine(item: ShelfItem): string {
  return [item.from, formatAge(Date.now(), item.created_at)]
    .filter((part) => part !== "")
    .join(" · ");
}

/** A short relative age for the meta line. */
export function formatAge(nowMs: number, thenMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - thenMs) / 1000));
  if (seconds < 60) {
    return "just now";
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ago`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h ago`;
  }
  return `${Math.floor(seconds / 86400)}d ago`;
}

/** How a delete names its file: the name, or the id when it has none. */
export function deleteLabel(item: ShelfItem): string {
  return item.name !== "" ? item.name : item.file_id;
}

/** Who asked for a delete: a grid cell's trash icon or the viewer's Delete button. */
export type DeleteSource = "viewer" | "cell";

/** How long the list's notice stays before it leaves on its own. */
export const NOTICE_MS = 4000;

/** What the viewer shows: the file, whether Delete was tapped on it, its name. */
export interface ViewerCurrent {
  fileId: string;
  tapped: boolean;
  label: string;
}

/** A sheet or the Files page as the delete controller drives it. */
export interface DeleteSurface {
  deleteState(fileId: string, pending: boolean, error: string | null): void;
  viewerCurrent(): ViewerCurrent | null;
  viewerError(fileId: string, text: string | null): void;
  closeViewer(): void;
  showNotice(text: string): void;
}

/** A surface showing one file's delete state: the viewer implements it. */
export interface DeletePendingView {
  setDeletePending(fileId: string, pending: boolean): void;
}

/**
 * The grid cell's Delete control: a small trash icon in the corner on the
 * phone, a borderless icon button beside Download on the computer layout
 * (see session-desktop.css). Immediate, no confirm: the shelf is a
 * transient tray of copies, and the host evicts under retention and cap
 * anyway. The shelf-del class names the desktop row button; shelf-delete
 * keeps the phone corner and the unit tests.
 */
export function createCellDelete(
  item: ShelfItem,
  onDelete: (item: ShelfItem) => void,
  pending: boolean,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "shelf-delete shelf-del";
  button.dataset.fileId = item.file_id;
  button.title = `Delete ${deleteLabel(item)}`;
  button.setAttribute("aria-label", `Delete ${deleteLabel(item)}`);
  button.innerHTML = icon("trash");
  button.disabled = pending;
  button.addEventListener("click", () => onDelete(item));
  return button;
}

/**
 * The viewer bar's Delete button, appended to the bar's action row. Null
 * when the feature is off — then the bar keeps its old shape.
 */
export function createViewerDelete(
  actions: HTMLElement,
  current: () => ShelfItem | undefined,
  onDelete: ((item: ShelfItem) => void) | null,
): HTMLButtonElement | null {
  if (!onDelete) {
    return null;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "viewer-delete";
  button.id = "shelf-delete";
  button.setAttribute("aria-label", "Delete");
  button.innerHTML = labelledButtonHtml("trash", "Delete");
  button.addEventListener("click", () => {
    const item = current();
    if (item) {
      onDelete(item);
    }
  });
  actions.append(button);
  return button;
}

/**
 * The delete state behind one open sheet: which files have a delete in
 * flight, and the one inline error line a failed delete leaves. The sheet
 * owns one; the controller drives it through the sheet's deleteState.
 */
export class ShelfDeleteUi {
  private readonly pending = new Set<string>();
  private error: HTMLElement | null = null;
  private notice: HTMLElement | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  /** The error and notice lines go between the empty note and the sections. */
  mount(body: HTMLElement, grid: HTMLElement): void {
    const line = document.createElement("p");
    line.className = "shelf-delete-error";
    line.id = "shelf-delete-error";
    line.hidden = true;
    body.insertBefore(line, grid);
    this.error = line;

    const notice = document.createElement("p");
    notice.className = "shelf-delete-notice";
    notice.id = "shelf-delete-notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    notice.hidden = true;
    body.insertBefore(notice, grid);
    this.notice = notice;
  }

  /** A newer notice replaces the one showing; it leaves after NOTICE_MS. */
  showNotice(text: string): void {
    const line = this.notice;
    if (!line) {
      return;
    }
    this.clearNoticeTimer();
    line.hidden = false;
    line.textContent = text;
    this.noticeTimer = setTimeout(() => this.clearNotice(), NOTICE_MS);
  }

  /** Opening a file removes the notice at once. */
  clearNotice(): void {
    this.clearNoticeTimer();
    if (this.notice) {
      this.notice.hidden = true;
      this.notice.textContent = "";
    }
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  isPending(fileId: string): boolean {
    return this.pending.has(fileId);
  }

  setPending(
    fileId: string,
    pending: boolean,
    grid: HTMLElement | null,
    viewer: DeletePendingView | null,
  ): void {
    if (pending) {
      this.pending.add(fileId);
    } else {
      this.pending.delete(fileId);
    }
    if (grid) {
      for (const control of grid.querySelectorAll<HTMLButtonElement>(".shelf-delete")) {
        if (control.dataset.fileId === fileId) {
          control.disabled = pending;
        }
      }
    }
    viewer?.setDeletePending(fileId, pending);
  }

  /** Null clears the line; a name paints `Couldn't delete <name>`. */
  showError(name: string | null): void {
    const line = this.error;
    if (!line) {
      return;
    }
    line.hidden = name === null;
    line.textContent = name === null ? "" : `Couldn't delete ${name}`;
  }
}
