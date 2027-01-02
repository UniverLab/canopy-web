// SPDX-License-Identifier: Apache-2.0
// A command shown in Settings on the computer layout: the text in a
// monospace field with a copy icon inside it at the right. Pressing the
// icon copies the command and morphs Copy into Check for two seconds,
// with a short morph between the two icons; a refused copy selects the
// text and says so in the step's live region.

import { mountMorphSlot } from "./icons-dom.js";
import type { MorphSlot } from "./icons-dom.js";
import { esc } from "./sheet.js";
import { selectText } from "./ai-chats-section.js";
import { copyText, TERM_COPY_FAILURE } from "./term-copy.js";

/** How long the Check icon stays before morphing back to Copy. */
export const COPY_FIELD_FLASH_MS = 2000;

/**
 * One copy field: the code the button copies, the icon button at the
 * right and the step's live region. The code keeps the ai-chats text id
 * so a refused copy still selects it by hand.
 */
export function renderCopyField(text: string, index: number, label: string): string {
  return (
    `<p class="copy-field">` +
    `<code class="ai-text" id="ai-chats-text-${index}">${esc(text)}</code>` +
    `<button type="button" class="copy-field-btn" data-copy-field="${index}" ` +
    `data-copy-text="${esc(text)}" aria-label="${esc(label)}">` +
    `<span class="icon-slot" data-copy-icon="${index}"></span></button>` +
    `</p>` +
    `<span class="ai-status" role="status" data-ai-status="${index}"></span>`
  );
}

/** Wire every copy field under `root`; returns the cleanup. */
export function wireCopyFields(
  root: ParentNode,
  copy: (text: string) => Promise<boolean> = copyText,
): () => void {
  const cleanups: Array<() => void> = [];
  for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-copy-field]")) {
    const index = button.dataset["copyField"] ?? "";
    const text = button.dataset["copyText"] ?? "";
    const slot = button.querySelector<HTMLElement>("[data-copy-icon]");
    if (slot === null) {
      continue;
    }
    const morph: MorphSlot = mountMorphSlot(slot, "copy");
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onClick = (): void => {
      void copy(text).then((ok) => {
        if (ok) {
          morph.to("check");
          const status = root.querySelector(`[data-ai-status="${index}"]`);
          if (status) {
            status.textContent = "Copied";
          }
          if (timer !== null) {
            clearTimeout(timer);
          }
          timer = setTimeout(() => {
            timer = null;
            morph.to("copy");
            const later = root.querySelector(`[data-ai-status="${index}"]`);
            if (later?.isConnected === true) {
              later.textContent = "";
            }
          }, COPY_FIELD_FLASH_MS);
        } else {
          const code = root.querySelector(`#ai-chats-text-${index}`);
          if (code) {
            selectText(code);
          }
          const status = root.querySelector(`[data-ai-status="${index}"]`);
          if (status) {
            status.textContent = TERM_COPY_FAILURE;
          }
        }
      });
    };
    button.addEventListener("click", onClick);
    cleanups.push(() => {
      button.removeEventListener("click", onClick);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      morph.destroy();
    });
  }
  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
