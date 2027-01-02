// SPDX-License-Identifier: Apache-2.0
// The Graphs list's sync dot: a small status mark in the heading, not a
// button. Assistive technology reads its state; a visually hidden live
// region announces only the change to and from "Could not update".

import type { SyncView } from "./graphs-sync.js";

/** The state the dot reads as, for assistive technology. */
export function syncDotText(view: SyncView): string {
  if (view.failed) {
    return "Could not update";
  }
  return view.pulsing ? "Syncing" : "Up to date";
}

function dotClasses(view: SyncView): string {
  return `sync-dot${view.pulsing ? " is-pulsing" : ""}${view.failed ? " is-failed" : ""}`;
}

/** The dot and its live region, as one heading fragment. */
export function syncDotHtml(view: SyncView): string {
  const text = syncDotText(view);
  return (
    `<span class="${dotClasses(view)}" role="img" aria-label="${text}" title="${text}" ` +
    `data-failed="${String(view.failed)}"></span>` +
    `<span class="sr-only" role="status">${view.failed ? "Could not update" : ""}</span>`
  );
}

/** Repaints every sync dot under `root` in place; the live region speaks
 * only when the failure flips. */
export function patchSyncDot(root: HTMLElement, view: SyncView): void {
  for (const dot of root.querySelectorAll<HTMLElement>(".sync-dot")) {
    const failed = String(view.failed);
    const flipped = dot.dataset.failed !== failed;
    dot.className = dotClasses(view);
    const text = syncDotText(view);
    dot.setAttribute("aria-label", text);
    dot.setAttribute("title", text);
    dot.dataset.failed = failed;
    const live = dot.nextElementSibling;
    if (flipped && live?.getAttribute("role") === "status") {
      live.textContent = view.failed ? "Could not update" : "Up to date";
    }
  }
}
