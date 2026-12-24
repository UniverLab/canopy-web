// SPDX-License-Identifier: Apache-2.0
// The viewer's delete error line: one line under the viewer's bar that a
// failed Delete leaves, read out at once (assertive). The list's notice
// lives in shelf-delete.ts; this line only ever sits inside the viewer.
// Text goes in as a text node, like everywhere else on the shelf.

export const VIEWER_ERROR_ID = "shelf-viewer-error";

/** The one error line inside the viewer overlay. */
export class ViewerDeleteLines {
  private readonly line: HTMLParagraphElement;

  /** The line goes in front of the bar so the bar stays the last row. */
  constructor(overlay: HTMLElement, bar: HTMLElement) {
    const line = document.createElement("p");
    line.className = "viewer-delete-error";
    line.id = VIEWER_ERROR_ID;
    line.setAttribute("role", "alert");
    line.setAttribute("aria-live", "assertive");
    line.hidden = true;
    overlay.insertBefore(line, bar);
    this.line = line;
  }

  /** Null clears the line; any text shows it as the single error line. */
  setError(text: string | null): void {
    this.line.hidden = text === null;
    this.line.textContent = text ?? "";
  }
}

/** Pending reads "Deleting…" and holds the button; idle reads "Delete". */
export function paintViewerDelete(button: HTMLButtonElement | null, pending: boolean): void {
  if (button) {
    const text = pending ? "Deleting…" : "Delete";
    button.disabled = pending;
    button.setAttribute("aria-label", text);
    const label = button.querySelector(".btn-label");
    if (label) {
      label.textContent = text;
    }
  }
}
