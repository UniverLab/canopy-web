// SPDX-License-Identifier: Apache-2.0
// The Files shelf's order: newest first by default, or oldest first, chosen
// with one button beside the layout switch and remembered on the device.
// One place decides the order, so the sheet, the page and the picker agree.

import type { ShelfItem } from "./protocol.js";

export type ShelfOrder = "newest" | "oldest";

/** The localStorage key the order choice persists under. */
export const SHELF_ORDER_KEY = "shelf-order";

/** The remembered order; anything but an exact "oldest" reads as newest. */
export function storedShelfOrder(): ShelfOrder {
  try {
    return globalThis.localStorage?.getItem(SHELF_ORDER_KEY) === "oldest" ? "oldest" : "newest";
  } catch {
    return "newest";
  }
}

/** Remember the order for the next visit; a blocked store keeps it for this one. */
export function saveShelfOrder(order: ShelfOrder): void {
  try {
    globalThis.localStorage?.setItem(SHELF_ORDER_KEY, order);
  } catch {
    // A full or blocked store keeps the choice for this visit only.
  }
}

/** A copy of the items in the chosen order; equal times fall back to file_id. */
export function orderShelfItems(items: ShelfItem[], order: ShelfOrder): ShelfItem[] {
  const direction = order === "newest" ? -1 : 1;
  return [...items].sort((a, b) => {
    if (a.created_at !== b.created_at) {
      return (a.created_at - b.created_at) * direction;
    }
    return a.file_id < b.file_id ? -1 : a.file_id > b.file_id ? 1 : 0;
  });
}

/** The order button: it shows the order it is in, and says what a press does. */
export function buildOrderButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "shelf-order-toggle";
  return button;
}

/** Paint the order button for the current order. */
export function syncOrderButton(button: HTMLButtonElement, order: ShelfOrder): void {
  const newest = order === "newest";
  button.textContent = newest ? "Newest first" : "Oldest first";
  button.setAttribute("aria-label", newest ? "Show oldest first" : "Show newest first");
}
