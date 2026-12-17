// SPDX-License-Identifier: Apache-2.0
// The Prompt Builder's Send-as-typed row: the checkbox beside the normal
// send, the reason line, and the in-place sync that keeps them truthful
// after edits without a focus-dropping repaint. Split out of builder.ts
// to keep the sheet a readable size.

import { typedLine, typedReason } from "./draft.js";
import type { PromptDraft } from "./protocol.js";
import { esc } from "./sheet.js";

/** The Schedule button's title while Send-as-typed is armed. */
export const TYPED_NO_SCHEDULE = "Send as typed cannot be scheduled.";

// The checkbox is enabled only for a draft typedLine accepts; otherwise
// the reason says why. The reason line stays hidden while the choice is
// available.
export function typedRowHtml(typed: boolean, draft: PromptDraft): string {
  const line = typedLine(draft);
  const reason = line === null ? typedReason(draft) : "";
  const boxAttrs = `${typed ? " checked" : ""}${line === null ? " disabled" : ""}`;
  return `
        <label class="builder-typed"><input type="checkbox" id="builder-typed"${boxAttrs}> Send as typed</label>
        <p class="field-hint" id="builder-typed-reason" role="status"${reason === "" ? " hidden" : ""}>${esc(reason)}</p>`;
}

// Patch the row in place after any change that keeps the sheet painted:
// the checkbox follows eligibility (disarming a choice the draft no
// longer qualifies for) and the Schedule button follows the arming.
// Returns the corrected arming.
export function syncTypedRow(
  body: HTMLElement | null,
  draft: PromptDraft,
  typed: boolean,
): boolean {
  if (!body) {
    return typed;
  }
  const box = body.querySelector<HTMLInputElement>("#builder-typed");
  if (!box) {
    return typed;
  }
  const line = typedLine(draft);
  const armed = line === null ? false : typed;
  box.checked = armed;
  box.disabled = line === null;
  const reason = body.querySelector<HTMLElement>("#builder-typed-reason");
  if (reason) {
    const text = line === null ? typedReason(draft) : "";
    reason.textContent = text;
    reason.hidden = text === "";
  }
  const schedule = body.querySelector<HTMLButtonElement>("#builder-schedule");
  if (schedule) {
    schedule.disabled = armed;
    if (armed) {
      schedule.title = TYPED_NO_SCHEDULE;
    } else {
      schedule.removeAttribute("title");
    }
  }
  return armed;
}
