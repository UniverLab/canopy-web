// SPDX-License-Identifier: Apache-2.0
// The viewer's text, markdown and download-card bodies: the blob's text is
// read once and painted only while the viewer still shows that file. Split
// out of shelf-viewer.ts to keep that file under its size cap.

import { formatBytes } from "./preview.js";
import type { ShelfItem } from "./protocol.js";
import { renderMarkdown } from "./shelf-markdown.js";

/** Everything else: name, size, type and a blob download. */
export function paintCard(card: HTMLElement, item: ShelfItem, url: string): void {
  const name = document.createElement("p");
  name.className = "viewer-card-name";
  name.textContent = item.name;
  const meta = document.createElement("p");
  meta.className = "viewer-card-meta";
  meta.textContent = `${formatBytes(item.size)} · ${item.mime === "" ? "unknown type" : item.mime}`;
  const link = document.createElement("a");
  link.className = "viewer-download";
  link.textContent = "Download";
  link.download = item.name;
  link.href = url;
  card.replaceChildren(name, meta, link);
  card.hidden = false;
}

/** Text and code: one text node, never HTML. */
export function paintText(node: HTMLElement, blob: Blob | null, stillShown: () => boolean): void {
  node.textContent = "";
  if (!blob) {
    return;
  }
  void blob.text().then((value) => {
    if (stillShown()) {
      node.textContent = value;
    }
  });
}

/** Markdown as formatted text: safe nodes only, never raw HTML. */
export function paintMarkdown(node: HTMLElement, blob: Blob | null, stillShown: () => boolean): void {
  node.replaceChildren();
  if (!blob) {
    return;
  }
  void blob.text().then((value) => {
    if (stillShown()) {
      node.replaceChildren(renderMarkdown(value));
    }
  });
}
