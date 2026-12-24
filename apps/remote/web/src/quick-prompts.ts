// SPDX-License-Identifier: Apache-2.0
// The Quick prompts sheet: the host's named prompts, one tap away on a
// phone. Opening asks the list afresh (a prompt added on the computer shows
// without a reload); one tap sends that prompt to the open session once and
// closes the sheet when the host accepts it. A tap while a send waits does
// nothing. A host that answers `composing` (the person is mid-line) or any
// other error shows the message on the sheet; nothing retries by itself.

import { newReqId } from "./protocol.js";
import type { QuickPrompt } from "./protocol-quick.js";
import { buildQuickPromptsSheetRows } from "./quick-prompts-rows.js";
import { Sheet } from "./sheet.js";

/** The line the sheet shows when the host answers `composing`. */
export const COMPOSING_MESSAGE = "Finish or clear the text you are writing first.";

export interface QuickPromptsCallbacks {
  /** Ask the host for the quick prompts; false when nothing went out. */
  onList: (req: string) => boolean;
  /** Send one prompt by name to the open session; false when nothing went out. */
  onPrompt: (name: string, req: string) => boolean;
}

interface QuickPromptsState {
  /** Null until the host's list lands. */
  items: QuickPrompt[] | null;
  listReq: string | null;
  promptReq: string | null;
  error: string | null;
}

function freshState(): QuickPromptsState {
  return { items: null, listReq: null, promptReq: null, error: null };
}

export class QuickPromptsSheet {
  private readonly sheet: Sheet;
  private readonly callbacks: QuickPromptsCallbacks;
  private body: HTMLElement | null = null;
  private state: QuickPromptsState = freshState();

  constructor(callbacks: QuickPromptsCallbacks) {
    this.callbacks = callbacks;
    this.sheet = new Sheet({ kind: "quick-prompts", title: "Quick prompts" }, () => this.close());
  }

  get isOpen(): boolean {
    return this.sheet.isOpen;
  }

  open(parent: HTMLElement): void {
    if (this.sheet.isOpen) {
      return;
    }
    this.state = freshState();
    this.body = this.sheet.mount(parent);
    this.body.addEventListener("click", (ev) => this.onRowClick(ev));
    this.render();
    this.requestList();
  }

  close(): void {
    this.state = freshState();
    this.body = null;
    this.sheet.close();
  }

  /** The host's quick_prompts reply: true when it answers this sheet's request. */
  handleList(req: string, items: QuickPrompt[]): boolean {
    if (this.state.listReq === null || this.state.listReq !== req) {
      return false;
    }
    this.state.listReq = null;
    this.state.items = items;
    this.render();
    return true;
  }

  /** An `ok` reply: the host accepted the prompt, so the sheet closes. */
  handleOk(req: string): boolean {
    if (this.state.promptReq === null || this.state.promptReq !== req) {
      return false;
    }
    this.close();
    return true;
  }

  /**
   * An `error` reply for this sheet's pending request. Every failure keeps
   * the sheet open with the message; `composing` gets its own sentence.
   */
  handleError(message: string, req: string | null, code: string): boolean {
    const listMatch = this.state.listReq !== null && (req === null || this.state.listReq === req);
    const promptMatch =
      this.state.promptReq !== null && (req === null || this.state.promptReq === req);
    if (!listMatch && !promptMatch) {
      return false;
    }
    if (listMatch) {
      this.state.listReq = null;
      this.state.items = [];
    }
    if (promptMatch) {
      this.state.promptReq = null;
    }
    this.state.error = code === "composing" ? COMPOSING_MESSAGE : message;
    this.render();
    return true;
  }

  private requestList(): void {
    const req = newReqId();
    this.state.listReq = req;
    if (!this.callbacks.onList(req)) {
      this.state.listReq = null;
      this.state.items = [];
      this.state.error = "Not connected";
      this.render();
    }
  }

  private onRowClick(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return;
    }
    const row = target.closest<HTMLButtonElement>("button.quick-prompt");
    const index = Number(row?.dataset.index);
    const prompt = this.state.items?.[index];
    if (prompt !== undefined) {
      this.send(prompt.name);
    }
  }

  private send(name: string): void {
    // One tap while a send waits sends nothing.
    if (this.state.promptReq !== null) {
      return;
    }
    const req = newReqId();
    this.state.promptReq = req;
    this.state.error = null;
    if (!this.callbacks.onPrompt(name, req)) {
      this.state.promptReq = null;
      this.state.error = "Not connected";
    }
    this.render();
  }

  private render(): void {
    if (this.body === null) {
      return;
    }
    this.body.innerHTML = buildQuickPromptsSheetRows({
      items: this.state.items,
      busy: this.state.promptReq !== null,
      error: this.state.error,
    });
  }
}
