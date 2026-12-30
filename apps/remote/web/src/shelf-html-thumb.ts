// SPDX-License-Identifier: Apache-2.0
// HTML thumbnails for shelf cells: the start of the page inside a frame
// isolated exactly like the viewer's (shelf-viewer.ts) — an opaque origin,
// no scripts, no network — so the cell shows the page without running it.
// Kept in its own module because shelf.ts and shelf-viewer.ts sit near the
// 800-line cap.

import type { ShelfItem } from "./protocol.js";
import { previewKind } from "./preview.js";

/** HTML files at or under this size earn a live thumbnail in their cell. */
export const HTML_THUMB_BYTES = 512 * 1024;

/**
 * The frame policy the viewer carries, shared here so the thumbnail cannot
 * drift from it: no scripts, no storage, no top navigation — and no network
 * either, while inline styles and embedded data: images keep working.
 */
export const HTML_FRAME_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; " +
  "style-src-attr 'unsafe-inline'; style-src-elem 'unsafe-inline'";

/** An HTML file small enough that the shelf fetches it for a thumbnail. */
export function shouldFetchHtmlThumb(item: ShelfItem): boolean {
  return previewKind(item.mime, item.name) === "html" && item.size <= HTML_THUMB_BYTES;
}

/**
 * An inert frame showing the start of a fetched HTML file: the opaque blob
 * URL plus the sandbox and policy above run no script and fetch nothing.
 * The cell owns fallback — on error it drops the frame for the icon mark.
 */
export function buildHtmlThumb(url: string): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.className = "shelf-thumb-html";
  frame.setAttribute("sandbox", "");
  frame.setAttribute("csp", HTML_FRAME_CSP);
  frame.src = url;
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  return frame;
}

/** Append the thumbnail frame, dropping it for the icon mark on error. */
export function mountHtmlThumb(thumb: Element, cell: Element, url: string): void {
  if (thumb.querySelector("iframe.shelf-thumb-html")) return;
  const frame = buildHtmlThumb(url);
  frame.addEventListener("error", () => {
    frame.remove();
    cell.classList.remove("loaded");
  });
  thumb.append(frame);
  cell.classList.add("loaded");
}
