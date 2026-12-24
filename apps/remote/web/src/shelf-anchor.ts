// SPDX-License-Identifier: Apache-2.0
// Keeps the file a person is looking at in place when the shelf is rebuilt:
// a file that arrives, or a refresh, must not push the list under their
// thumb. At the very top there is nothing to hold, so nothing moves.

/** The first cell still on screen, and how far below the scroller's top it sits. */
export interface ShelfAnchor {
  fileId: string;
  offset: number;
}

/** The element that scrolls the grid: the nearest scrollable ancestor, else the grid. */
export function scrollerOf(grid: HTMLElement): HTMLElement {
  for (let el = grid.parentElement; el; el = el.parentElement) {
    const overflow = globalThis.getComputedStyle(el).overflowY;
    if (overflow === "auto" || overflow === "scroll") {
      return el;
    }
  }
  return grid;
}

/** Record the first visible cell; null when the scroller sits at the top. */
export function captureAnchor(scroller: HTMLElement, grid: HTMLElement): ShelfAnchor | null {
  if (scroller.scrollTop <= 0) {
    return null;
  }
  const top = scroller.getBoundingClientRect().top;
  for (const cell of grid.querySelectorAll<HTMLElement>(".shelf-item")) {
    const rect = cell.getBoundingClientRect();
    if (rect.bottom > top && cell.dataset.fileId) {
      return { fileId: cell.dataset.fileId, offset: rect.top - top };
    }
  }
  return null;
}

/** Scroll so the anchored cell sits where it was; a cell gone leaves it be. */
export function restoreAnchor(
  scroller: HTMLElement,
  grid: HTMLElement,
  anchor: ShelfAnchor | null,
): void {
  if (anchor === null) {
    return;
  }
  for (const cell of grid.querySelectorAll<HTMLElement>(".shelf-item")) {
    if (cell.dataset.fileId !== anchor.fileId) {
      continue;
    }
    const top = scroller.getBoundingClientRect().top;
    scroller.scrollTop += cell.getBoundingClientRect().top - top - anchor.offset;
    return;
  }
}
