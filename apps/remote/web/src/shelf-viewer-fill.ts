// SPDX-License-Identifier: Apache-2.0
// The viewer's text and markdown bodies: the blob's text is read once and
// painted only while the viewer still shows that file. Split out of
// shelf-viewer.ts to keep that file under its size cap.

import { renderMarkdown } from "./shelf-markdown.js";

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
