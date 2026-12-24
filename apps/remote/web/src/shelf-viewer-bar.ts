// SPDX-License-Identifier: Apache-2.0
// The viewer bar, built once. On a phone it has two rows (the head, then the
// actions); above 640 px the wrappers vanish. Download, Attach and Delete carry
// an icon and a label; the label hides on a phone, so the accessible name
// lives on aria-label. The layout is in shelf-viewer-bar.css.

import { icon } from "./icons-dom.js";
import "./shelf-viewer-bar.css";

/** The bar's parts the viewer reads and writes; ids and classes are unchanged. */
export interface ViewerBar {
  bar: HTMLElement;
  /** The second row: where the viewer appends its Attach and Delete buttons. */
  actions: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  link: HTMLAnchorElement;
  close: HTMLButtonElement;
  title: HTMLElement;
  caption: HTMLElement;
  meta: HTMLElement;
  counter: HTMLElement;
}

/** An icon and a text label; the label hides on a phone. */
export function labelledButtonHtml(name: "arrowDown" | "paperclip" | "deleteLeft", text: string): string {
  return `${icon(name)}<span class="btn-label">${text}</span>`;
}

const BAR_HTML =
  `<div class="viewer-bar-head">` +
  `<div class="viewer-caption-block">` +
  `<span class="viewer-name" id="shelf-name"></span>` +
  `<span class="viewer-caption" id="shelf-caption" hidden></span>` +
  `<span class="viewer-meta" id="shelf-meta"></span>` +
  `</div>` +
  `<span class="viewer-count" id="shelf-count"></span>` +
  `<button type="button" class="viewer-close" id="shelf-viewer-close" aria-label="Close">${icon("x")}</button>` +
  `</div>` +
  `<div class="viewer-bar-actions">` +
  `<button type="button" id="shelf-prev" aria-label="Previous file">${icon("chevronLeft")}</button>` +
  `<button type="button" id="shelf-next" aria-label="Next file">${icon("chevronRight")}</button>` +
  `<a class="viewer-download" id="shelf-download" aria-label="Download">${labelledButtonHtml("arrowDown", "Download")}</a>` +
  `</div>`;

/** Builds the bar's markup. The caller appends it and wires the controls. */
export function buildViewerBar(): ViewerBar {
  const bar = document.createElement("div");
  bar.className = "viewer-bar";
  bar.innerHTML = BAR_HTML;
  const q = <T extends Element>(selector: string) => bar.querySelector(selector) as T;
  return {
    bar,
    actions: q(".viewer-bar-actions"),
    prev: q("#shelf-prev"),
    next: q("#shelf-next"),
    link: q("#shelf-download"),
    close: q("#shelf-viewer-close"),
    title: q("#shelf-name"),
    caption: q("#shelf-caption"),
    meta: q("#shelf-meta"),
    counter: q("#shelf-count"),
  };
}
