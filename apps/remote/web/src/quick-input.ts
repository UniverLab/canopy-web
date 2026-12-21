// SPDX-License-Identifier: Apache-2.0
// The session view's mobile quick input: a real native textarea (the
// phone keyboard's own dictation key works in it) directly above the
// keybar, with Send going out through the existing onSendTyped path.
// The mic slot appears only behind the dictation gate; without it the
// bar is textarea plus Send. Send stays off the primary style on
// purpose: the session view rests with no teal call-to-action, the
// terminal is the input.
//
// QuickInputBar owns the bar's pinned-open state across renders (open
// on a phone, shut on a wide screen until the Quick toggle pins it)
// plus the wiring handle, so the session route only renders, wires,
// and tears down.

import type { CatalogStore } from "./catalog.js";
import { MicControl, micVisible } from "./dictation.js";
import { isPhoneLayout } from "./term-controls.js";

function micButtonsHtml(): string {
  return `<button type="button" id="quick-input-mic" aria-label="Dictate with microphone">Mic</button>
        <button type="button" id="quick-input-cancel" hidden>Cancel</button>`;
}

export function quickInputHtml(opts: { mic: boolean; open: boolean }): string {
  const mic = opts.mic ? micButtonsHtml() : "";
  return `
      <div class="quick-input" id="quick-input"${opts.open ? "" : " hidden"}>
        <label class="quick-input-field"><span class="quick-input-label">Quick input</span>
          <textarea id="quick-input-text" rows="1" enterkeyhint="send"></textarea>
        </label>
        ${mic}
        <button type="button" id="quick-input-send">Send</button>
        <p class="quick-input-status" id="quick-input-status" role="status" hidden></p>
      </div>`;
}

export interface QuickInputDeps {
  /** The dictation gate: catalog.stt, never a guest, MediaRecorder present. */
  mic: boolean;
  /** One line exactly as typed, through the input frame; the bar clears unless false. */
  onSend?: (text: string) => boolean | void;
  /** A transcribe frame for the host's BYO STT; false when unsent. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
}

export interface QuickInputHandle {
  /** Recompute textarea height (e.g. after unhiding the bar). */
  fit: () => void;
  /** Unmount: drop listeners, stop any recording, send nothing. */
  dispose: () => void;
  /** A `transcribed` reply: true when it answers this bar's pending request. */
  handleTranscribed: (req: string, text: string) => boolean;
  /** An `error` reply: true when it answers this bar's pending transcribe request. */
  handleError: (req: string | null, message: string) => boolean;
  /** Re-sync the mic buttons in place when the host catalog updates. */
  setMic: (enabled: boolean) => void;
}

/** Rows the textarea may grow to before it scrolls instead. */
const QUICK_INPUT_MAX_ROWS = 4;

export function wireQuickInput(root: HTMLElement, deps: QuickInputDeps): QuickInputHandle | null {
  const area = root.querySelector<HTMLElement>("#quick-input");
  const input = root.querySelector<HTMLTextAreaElement>("#quick-input-text");
  if (area === null || input === null) {
    return null;
  }
  const fit = (): void => {
    input.style.height = "auto";
    const line = Number.parseFloat(getComputedStyle(input).lineHeight) || 20;
    const max = line * QUICK_INPUT_MAX_ROWS;
    input.style.height = `${Math.min(input.scrollHeight, max)}px`;
    input.style.overflowY = input.scrollHeight > max ? "auto" : "hidden";
  };
  const onInput = (): void => {
    fit();
  };
  input.addEventListener("input", onInput);
  const sendButton = root.querySelector<HTMLButtonElement>("#quick-input-send");
  const doSend = (): void => {
    const text = input.value;
    if (text.trim() === "") {
      return;
    }
    if (deps.onSend?.(`${text}\r`) === false) {
      return;
    }
    input.value = "";
    fit();
  };
  sendButton?.addEventListener("click", doSend);
  let mic: MicControl | null = null;
  const setMic = (enabled: boolean): void => {
    const existing = area.querySelector<HTMLButtonElement>("#quick-input-mic");
    if (!enabled) {
      mic?.dispose();
      mic = null;
      existing?.remove();
      area.querySelector<HTMLButtonElement>("#quick-input-cancel")?.remove();
      const status = area.querySelector<HTMLElement>("#quick-input-status");
      if (status !== null) {
        status.textContent = "";
        status.hidden = true;
      }
      return;
    }
    if (existing === null && sendButton !== null) {
      sendButton.insertAdjacentHTML("beforebegin", micButtonsHtml());
    }
    if (mic === null) {
      mic = new MicControl((req, mime, dataB64) => deps.onTranscribe?.(req, mime, dataB64) ?? false);
      mic.bind({
        button: area.querySelector<HTMLButtonElement>("#quick-input-mic"),
        cancel: area.querySelector<HTMLButtonElement>("#quick-input-cancel"),
        status: area.querySelector<HTMLElement>("#quick-input-status"),
        input,
      });
    }
  };
  setMic(deps.mic);
  fit();
  return {
    fit,
    dispose: () => {
      // The bar's elements die with the next render; dropping the input
      // listener and the mic is enough for the teardown path.
      input.removeEventListener("input", onInput);
      mic?.dispose();
      mic = null;
    },
    handleTranscribed: (req, text) => mic?.handleTranscribed(req, text) ?? false,
    handleError: (req, message) => mic?.handleError(req, message) ?? false,
    setMic,
  };
}

export interface QuickInputBarDeps {
  /** The host catalog: its stt flag gates the bar's mic slot. */
  catalog: CatalogStore | null;
  /** Guests never see the mic; the owner shell leaves this unset. */
  guest: boolean;
  /** One line exactly as typed, through the input frame. */
  onSend: (text: string) => boolean | void;
  /** A transcribe frame for the host's BYO STT; false when unsent. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
}

/** The quick input's pinned-open state and wiring handle across renders. */
export class QuickInputBar {
  // Null follows the layout (open on a phone); a tap pins it open or
  // shut until the next render.
  private open: boolean | null = null;
  private handle: QuickInputHandle | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly deps: QuickInputBarDeps) {}

  /** The bar's HTML for the session template at the current open state. */
  html(): string {
    return quickInputHtml({ mic: this.micOpen(), open: this.open ?? isPhoneLayout() });
  }

  /** Wire the toggle and the bar after a render; null when absent. */
  wire(root: HTMLElement): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    const open = this.open ?? isPhoneLayout();
    // The toggle in the controls row pins the bar open or shut.
    const toggle = root.querySelector<HTMLButtonElement>("#term-quickinput");
    const paint = (next: boolean): void => {
      toggle?.setAttribute("aria-pressed", next ? "true" : "false");
      toggle?.setAttribute("aria-label", next ? "Hide quick input" : "Show quick input");
    };
    paint(open);
    toggle?.addEventListener("click", () => {
      const bar = root.querySelector<HTMLElement>("#quick-input");
      const next = bar?.hasAttribute("hidden") ?? false;
      this.open = next;
      if (bar) {
        bar.hidden = !next;
      }
      if (next) {
        this.handle?.fit();
      }
      paint(next);
    });
    this.handle = wireQuickInput(root, {
      mic: this.micOpen(),
      onSend: (text) => this.deps.onSend(text),
      onTranscribe: (req, mime, dataB64) => this.deps.onTranscribe?.(req, mime, dataB64) ?? false,
    });
    this.unsubscribe =
      this.deps.catalog?.subscribe(() => {
        this.handle?.setMic(this.micOpen());
      }) ?? null;
  }

  /** Unmount: drop the handle; a recording in flight stops, sent nothing. */
  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.handle?.dispose();
    this.handle = null;
  }

  /**
   * A `transcribed` reply for the bar: true when it answers the bar's
   * pending request — the text lands in its textarea for review, never
   * in the terminal.
   */
  handleTranscribed(req: string, text: string): boolean {
    return this.handle?.handleTranscribed(req, text) ?? false;
  }

  /** An `error` reply matching the bar's pending transcribe request. */
  handleError(req: string | null, message: string): boolean {
    return this.handle?.handleError(req, message) ?? false;
  }

  // The mic slot follows the single dictation gate (host stt, never a
  // guest, MediaRecorder present).
  private micOpen(): boolean {
    return micVisible(this.deps.catalog?.stt ?? false, this.deps.guest);
  }
}
