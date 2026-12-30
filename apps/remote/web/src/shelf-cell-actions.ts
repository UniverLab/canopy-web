// SPDX-License-Identifier: Apache-2.0
// The file row's two actions: Send to session and Delete, side by side at
// finger size. Every Files list (phone sheet, home page, side panel) and
// both layouts (mosaic and list) share this one row; Download lives only
// in the viewer. The send button uses the send icon, never the paperclip:
// the paperclip stays the viewer-only Attach button.

import type { ShelfItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import { createCellDelete, deleteLabel } from "./shelf-delete.js";
import type { ShelfGridOwner } from "./shelf.js";

/** What the row's Send button does: the surface targets its own session. */
export interface CellSendHooks {
  onSend: (item: ShelfItem) => void;
}

/**
 * The row under a cell: Send beside Delete. Send shows only while a
 * session is open that admits attachments; both are borderless icon
 * buttons at least 44 by 44 CSS pixels, twelve pixels apart, so the two
 * boxes never overlap.
 */
export function buildCellActions(
  owner: ShelfGridOwner,
  item: ShelfItem,
  hooks: CellSendHooks,
): HTMLElement {
  const actions = document.createElement("span");
  actions.className = "shelf-actions";
  const send = document.createElement("button");
  send.type = "button";
  send.className = "shelf-send";
  const label = `Send ${deleteLabel(item)} to session`;
  send.title = label;
  send.setAttribute("aria-label", label);
  send.innerHTML = icon("send");
  send.hidden = !owner.canSend(item.file_id);
  send.addEventListener("click", () => hooks.onSend(item));
  actions.append(send);
  const onDelete = owner.onDelete;
  if (onDelete) {
    actions.append(
      createCellDelete(item, (cellItem) => onDelete(cellItem, "cell"), owner.isDeletePending(item.file_id)),
    );
  }
  return actions;
}
