// SPDX-License-Identifier: Apache-2.0
// The home Files tab's session chooser: with no session open, Send asks
// the owner which admitting session takes the file. The side panel and a
// session's Files sheet skip this and target the open session directly.
// Hidden when no session admits attachments — then the row shows no Send.

import type { SessionItem, ShelfItem } from "./protocol.js";

/** Pick the session one file goes to; closing picks none. */
export interface SendPickerOptions {
  item: ShelfItem;
  sessions: SessionItem[];
  onPick: (sessionId: string) => void;
}

/** The open chooser's handle: closing after a pick or a dismissal. */
export interface SendPicker {
  close: () => void;
}

/**
 * Ask which session takes the file: one button per admitting session,
 * names as text. Esc and the backdrop close without picking.
 */
export function openSendPicker(parent: HTMLElement, opts: SendPickerOptions): SendPicker {
  const overlay = document.createElement("div");
  overlay.className = "sheet-overlay send-picker-overlay";
  const dialog = document.createElement("div");
  dialog.className = "sheet send-picker";
  dialog.setAttribute("role", "dialog");
  const label = `Send ${opts.item.name} to session`;
  dialog.setAttribute("aria-label", label);
  const heading = document.createElement("h3");
  heading.textContent = label;
  dialog.append(heading);
  for (const session of opts.sessions) {
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "send-picker-row";
    pick.dataset.sessionId = session.id;
    pick.textContent = session.name || session.id;
    pick.onclick = () => {
      close();
      opts.onPick(session.id);
    };
    dialog.append(pick);
  }
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "send-picker-cancel";
  cancel.textContent = "Cancel";
  cancel.onclick = close;
  dialog.append(cancel);
  overlay.append(dialog);
  overlay.onclick = (ev) => {
    if (ev.target === overlay) close();
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") {
      close();
    }
  };
  document.addEventListener("keydown", onKey);
  parent.append(overlay);
  function close(): void {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
  }
  dialog.querySelector("button")?.focus();
  return { close };
}
