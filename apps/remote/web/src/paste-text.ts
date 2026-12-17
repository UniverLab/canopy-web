// SPDX-License-Identifier: Apache-2.0
// One rule for every paste path: the key bar's Paste key, the terminal
// pane's paste event and Ctrl+V, and the fallback box all land here. Text
// goes out exactly as typed, with no carriage return of its own — the
// builder's Send-as-typed is the only path that appends one. Pasted text
// with line breaks must not submit half of it: inside bracketed paste the
// text is wrapped in the markers, otherwise the user confirms first.

import { Sheet, esc } from "./sheet.js";

/** The bracketed-paste envelope the host's readline parses as one paste. */
const BRACKET_OPEN = "\x1b[200~";
const BRACKET_CLOSE = "\x1b[201~";

type ClipboardLike = {
  readText?: () => Promise<string>;
};

/** The clipboard text, or null when the browser refuses. Never throws. */
export async function readClipboardText(): Promise<string | null> {
  try {
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard as
      | ClipboardLike
      | undefined;
    if (typeof clipboard?.readText !== "function") {
      return null;
    }
    return await clipboard.readText();
  } catch {
    return null;
  }
}

/** Wrap text in the bracketed-paste markers, byte for byte. */
export function wrapBracketed(text: string): string {
  return `${BRACKET_OPEN}${text}${BRACKET_CLOSE}`;
}

/** True when the text carries more than one line. */
export function isMultiline(text: string): boolean {
  return /[\r\n]/.test(text);
}

/**
 * The "are you sure" for a multiline paste outside bracketed mode: names
 * the line count, and fails closed (no paste) where no dialog exists.
 */
export function confirmPasteLines(text: string): boolean {
  const lines = text.split(/\r\n|\r|\n/).length;
  try {
    const dialog = (globalThis as unknown as { confirm?: (message: string) => boolean }).confirm;
    if (typeof dialog !== "function") {
      return false;
    }
    return dialog(`Paste ${lines} lines into the session?`);
  } catch {
    return false;
  }
}

/**
 * Insert pasted text: wrapped when the session has bracketed paste on,
 * confirmed once when multiline without it, then written. Empty text
 * writes nothing; a declined confirm writes nothing.
 */
export function insertPaste(
  text: string,
  bracketed: boolean,
  confirm: () => boolean,
  write: (text: string) => void,
): void {
  if (text === "") {
    return;
  }
  if (bracketed) {
    write(wrapBracketed(text));
    return;
  }
  if (isMultiline(text) && !confirm()) {
    return;
  }
  write(text);
}

export interface PasteBoxOptions {
  /** True while the session has bracketed paste on; read at Insert time. */
  bracketed: () => boolean;
  /** The multiline "are you sure"; read at Insert time. */
  confirm: () => boolean;
  /** Writes the pasted text to the session, with no carriage return. */
  write: (text: string) => void;
}

/**
 * The one-field box when the browser refuses clipboard access: the user
 * pastes by hand and Insert runs the same insert rule, then closes.
 */
export function openPasteBox(parent: HTMLElement, opts: PasteBoxOptions): void {
  // Self-close on the sheet's own X and Escape, like every other sheet.
  const sheet = new Sheet({ kind: "paste", title: "Paste text" }, () => sheet.close());
  const body = sheet.mount(parent);
  const close = (): void => sheet.close();
  body.innerHTML = `
    <form id="paste-form" class="paste-form">
      <label>Paste here
        <textarea id="paste-text" rows="4" placeholder="Long-press and paste"></textarea>
      </label>
      <p class="field-hint" id="paste-hint">${esc("Inserts the text exactly as typed, with nothing submitted.")}</p>
      <div class="sheet-actions">
        <button type="button" class="secondary" id="paste-cancel">Cancel</button>
        <button type="submit" class="primary" id="paste-insert">Insert</button>
      </div>
    </form>`;
  body.querySelector("#paste-cancel")?.addEventListener("click", close);
  body.querySelector("#paste-form")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const area = body.querySelector<HTMLTextAreaElement>("#paste-text");
    insertPaste(area?.value ?? "", opts.bracketed(), opts.confirm, opts.write);
    close();
  });
  body.querySelector<HTMLTextAreaElement>("#paste-text")?.focus();
}
