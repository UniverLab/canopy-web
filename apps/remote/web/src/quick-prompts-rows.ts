// SPDX-License-Identifier: Apache-2.0
// The Quick prompts sheet's markup: one tappable row per host prompt (name
// and one-line description, at least 44 px high), a loading or empty line,
// and the sheet's error line. Pure HTML so the sheet class only wires state.

import type { QuickPrompt } from "./protocol-quick.js";
import { esc } from "./sheet.js";

export interface QuickPromptsRowsView {
  /** Null until the host's list lands. */
  items: QuickPrompt[] | null;
  /** A prompt send is waiting for the host: every row stays put, none sends. */
  busy: boolean;
  error: string | null;
}

function rowHtml(item: QuickPrompt, index: number, busy: boolean): string {
  return `<li class="quick-prompt-item">
            <button type="button" class="quick-prompt" data-index="${index}"${busy ? " disabled" : ""}>
              <span class="quick-prompt-name">${esc(item.name)}</span>
              <span class="quick-prompt-desc">${esc(item.description)}</span>
            </button>
          </li>`;
}

function listStatus(view: QuickPromptsRowsView): string {
  if (view.items === null) {
    return `<p class="quick-prompts-status" role="status">Loading quick prompts…</p>`;
  }
  if (view.items.length === 0) {
    return `<p class="quick-prompts-status" role="status">This host has no quick prompts yet.</p>`;
  }
  const rows = view.items.map((item, index) => rowHtml(item, index, view.busy)).join("");
  return `<ul class="quick-prompts-list" id="quick-prompts-list">${rows}</ul>`;
}

export function buildQuickPromptsSheetRows(view: QuickPromptsRowsView): string {
  const error = view.error ?? "";
  return `
    <p class="sheet-error" id="quick-prompts-error" role="alert"${error === "" ? " hidden" : ""}>${esc(error)}</p>
    ${listStatus(view)}`;
}
