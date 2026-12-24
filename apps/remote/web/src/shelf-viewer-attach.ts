// SPDX-License-Identifier: Apache-2.0
// The viewer's "Attach to session" button, placed beside Download. It shows
// only while the session side can take an attachment and a file is on
// screen. A tap reads the file, closes the viewer, then hands the file over.

import type { ShelfItem } from "./protocol.js";
import { labelledButtonHtml } from "./shelf-viewer-bar.js";

/** The session side of the viewer's Attach button. */
export interface ShelfAttach {
  /** True while the open session can take an attachment right now. */
  canAttach: () => boolean;
  /** Attach one file. The viewer has already closed when this runs. */
  onAttach: (item: ShelfItem) => void;
}

export interface ViewerAttach {
  /** Show the button only while canAttach() and a file is on screen. */
  sync: () => void;
}

/** Add the button after `anchor` (Download) and return its sync handle. */
export function createViewerAttach(
  anchor: HTMLElement,
  current: () => ShelfItem | null,
  attach: ShelfAttach,
  close: () => void,
): ViewerAttach {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "viewer-attach";
  button.id = "shelf-attach";
  button.setAttribute("aria-label", "Attach to session");
  button.innerHTML = labelledButtonHtml("paperclip", "Attach to session");
  button.hidden = true;
  button.addEventListener("click", () => {
    const item = current();
    if (item === null) {
      return;
    }
    close();
    attach.onAttach(item);
  });
  anchor.insertAdjacentElement("afterend", button);
  return {
    sync: () => {
      button.hidden = current() === null || !attach.canAttach();
    },
  };
}
