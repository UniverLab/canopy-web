// SPDX-License-Identifier: Apache-2.0
// The Prompt Builder sheet: one clean composer — a multiline textarea, a
// raw toggle and one Send button. Send opens a small choice dialog (Send
// now or Schedule); scheduling reuses the existing flow with its date row
// above the buttons and no immediate-send button while active. With raw
// off the draft goes out as the plain-text prompt draft; with raw on the
// single line goes to the open session through the input frame with one
// carriage return, no paste envelope. The draft (text plus raw flag)
// survives closing the sheet until it is sent.

import type { CatalogStore } from "./catalog.js";
import {
  clearComposer,
  isSingleLine,
  loadComposer,
  parseStoredComposer,
  readRawComposer,
  saveComposer,
} from "./builder-composer.js";
import { MicControl, micVisible } from "./dictation.js";
import { TYPED_NO_SCHEDULE } from "./builder-typed.js";
import { wireDraft } from "./draft.js";
import type { DraftStorage } from "./draft.js";
import { newReqId } from "./protocol.js";
import type { PromptDraft, ScheduledItem } from "./protocol.js";
import { Sheet, esc } from "./sheet.js";

export interface BuilderCallbacks {
  /**
   * Unused by the composer (no preview surface); kept so the existing
   * callers compile unchanged.
   */
  onCompose: (draft: PromptDraft, req: string) => boolean;
  /** Returns false when the frame could not be sent (no connection). */
  onSend: (draft: PromptDraft, req: string) => boolean;
  /**
   * Send one line exactly as typed: the text (with its carriage return)
   * for the open session's input frame, no paste envelope. False when
   * nothing went out (no connection).
   */
  onSendTyped: (text: string, req: string) => boolean;
  /** Schedule the draft for fireAt (RFC 3339 UTC) on the open session. */
  onSchedule: (draft: PromptDraft, fireAt: string, req: string) => boolean;
  /** List the open session's pending schedules; the shell knows the id. */
  onScheduledList: (req: string) => boolean;
  onScheduledCancel: (scheduleId: string, req: string) => boolean;
  /** The composer's mic: a transcribe frame for the host's BYO STT. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
}

interface BuilderState {
  text: string;
  /** Raw sends the line through the input frame; never scheduled. */
  raw: boolean;
  /** The Send choice dialog (Send now or Schedule) is open. */
  choiceOpen: boolean;
  scheduleRow: boolean;
  sendReq: string | null;
  scheduleReq: string | null;
  listReq: string | null;
  cancelReq: { req: string; scheduleId: string } | null;
  /** The session's pending schedules; null until the first list lands. */
  scheduled: ScheduledItem[] | null;
  scheduleStatus: string | null;
  error: string | null;
}

function freshState(): BuilderState {
  return {
    text: "",
    raw: false,
    choiceOpen: false,
    scheduleRow: false,
    sendReq: null,
    scheduleReq: null,
    listReq: null,
    cancelReq: null,
    scheduled: null,
    scheduleStatus: null,
    error: null,
  };
}

// A datetime-local value in the device's own time zone: YYYY-MM-DDTHH:MM.
function toLocalInputValue(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function formatFireAt(fireAt: string): string {
  return new Date(fireAt).toLocaleString();
}

/** The wire form of the composer's text: one instruction section. */
function composerDraft(text: string): PromptDraft {
  return wireDraft({ sections: [{ title: "instruction", content: text }], skills: [] });
}

export class Builder {
  private readonly callbacks: BuilderCallbacks;
  private readonly storage: DraftStorage | null | undefined;
  private readonly sheet: Sheet;
  // The host catalog gates the composer's mic; the guest flow never
  // constructs a Builder, and its tests pass guest explicitly.
  private readonly catalog: CatalogStore;
  private readonly guest: boolean;
  private mic: MicControl | null = null;
  private micRendered = false;
  private unsubscribeCatalog: (() => void) | null = null;
  private state: BuilderState = freshState();
  private body: HTMLElement | null = null;
  private initialized = false;

  constructor(
    catalog: CatalogStore,
    callbacks: BuilderCallbacks,
    storage?: DraftStorage | null,
    opts?: { guest?: boolean },
  ) {
    this.catalog = catalog;
    this.guest = opts?.guest ?? false;
    this.callbacks = callbacks;
    this.storage = storage;
    this.sheet = new Sheet({ kind: "builder", title: "Prompt Builder" }, () => this.close());
  }

  get isOpen(): boolean {
    return this.sheet.isOpen;
  }

  open(parent: HTMLElement): void {
    if (this.sheet.isOpen) {
      return;
    }
    // The in-memory draft wins for the life of the page; sessionStorage
    // only seeds the first open (a reload) and mirrors every edit.
    const previous = { text: this.state.text, raw: this.state.raw };
    this.state = freshState();
    if (this.initialized) {
      this.state.text = previous.text;
      this.state.raw = previous.raw;
    } else {
      const loaded = loadComposer(this.storage);
      this.state.text = loaded.text;
      // A stored raw flag only survives on a single line.
      this.state.raw = loaded.raw && isSingleLine(loaded.text);
      const stored = readRawComposer(this.storage);
      if (stored !== null && parseStoredComposer(stored) === null) {
        this.state.text = "";
        this.state.raw = false;
        this.state.error = "Saved draft was unreadable; started fresh.";
      }
    }
    this.initialized = true;
    this.body = this.sheet.mount(parent);
    this.render();
    this.unsubscribeCatalog?.();
    this.unsubscribeCatalog = this.catalog.subscribe(() => {
      if (!this.sheet.isOpen) {
        return;
      }
      if (this.micRendered !== micVisible(this.catalog.stt, this.guest)) {
        this.render();
      }
    });
    // A guest asks the host for nothing: no schedule list, no catalog
    // fetch — the sheet is only the composer and its draft.
    if (!this.guest) {
      this.requestScheduledList();
    }
  }

  // Closing keeps the draft: memory and sessionStorage both still hold it.
  // A recording in flight stops and discards: unmount releases the mic.
  close(): void {
    this.unsubscribeCatalog?.();
    this.unsubscribeCatalog = null;
    this.state.choiceOpen = false;
    this.state.scheduleRow = false;
    this.state.sendReq = null;
    this.state.scheduleReq = null;
    this.state.listReq = null;
    this.state.cancelReq = null;
    this.mic?.dispose();
    this.mic = null;
    this.body = null;
    this.sheet.close();
  }

  /**
   * A `transcribed` reply for the composer: true when it answers the
   * mic's pending request — the text lands in the textarea for review,
   * never in the terminal.
   */
  handleTranscribed(req: string, text: string): boolean {
    return this.mic?.handleTranscribed(req, text) ?? false;
  }

  handleOk(req: string): boolean {
    if (this.state.sendReq !== null && this.state.sendReq === req) {
      this.state.sendReq = null;
      this.clear();
      this.close();
      return true;
    }
    // A cancel answers the same ok: drop the row, then refresh the list.
    if (this.state.cancelReq !== null && this.state.cancelReq.req === req) {
      const scheduleId = this.state.cancelReq.scheduleId;
      this.state.cancelReq = null;
      if (this.state.scheduled !== null) {
        this.state.scheduled = this.state.scheduled.filter((item) => item.id !== scheduleId);
      }
      this.render();
      this.requestScheduledList();
      return true;
    }
    return false;
  }

  // The host accepted the schedule: clear the composer like a Send, keep
  // the sheet open with a status line, and refresh the list.
  handleScheduled(req: string, item: ScheduledItem): boolean {
    if (this.state.scheduleReq === null || this.state.scheduleReq !== req) {
      return false;
    }
    this.state.scheduleReq = null;
    this.clear();
    this.state.choiceOpen = false;
    this.state.scheduleRow = false;
    this.state.scheduleStatus = `Scheduled for ${formatFireAt(item.fireAt)}`;
    this.render();
    this.requestScheduledList();
    return true;
  }

  handleScheduledList(req: string, items: ScheduledItem[]): boolean {
    if (this.state.listReq === null || this.state.listReq !== req) {
      return false;
    }
    this.state.listReq = null;
    this.state.scheduled = [...items].sort(
      (a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt),
    );
    this.render();
    return true;
  }

  handleError(message: string, req: string | null): boolean {
    if (this.mic?.handleError(req, message)) {
      return true;
    }
    const sendMatch = this.state.sendReq !== null && (req === null || this.state.sendReq === req);
    const scheduleMatch =
      this.state.scheduleReq !== null && (req === null || this.state.scheduleReq === req);
    const listMatch = this.state.listReq !== null && (req === null || this.state.listReq === req);
    const cancelMatch =
      this.state.cancelReq !== null && (req === null || this.state.cancelReq.req === req);
    if (!sendMatch && !scheduleMatch && !listMatch && !cancelMatch) {
      return false;
    }
    // Every failure keeps the draft: the message lands on the sheet's own
    // error line, even from an old host that answers every new frame with
    // unknown-frame.
    if (sendMatch) {
      this.state.sendReq = null;
    }
    if (scheduleMatch) {
      this.state.scheduleReq = null;
    }
    if (listMatch) {
      this.state.listReq = null;
    }
    if (cancelMatch) {
      this.state.cancelReq = null;
    }
    this.state.error = message;
    this.renderErrors();
    return true;
  }

  private clear(): void {
    this.state.text = "";
    this.state.raw = false;
    clearComposer(this.storage);
  }

  private save(): void {
    saveComposer({ text: this.state.text, raw: this.state.raw }, this.storage);
  }

  private render(): void {
    const body = this.body;
    if (!body) {
      return;
    }
    const rawEligible = isSingleLine(this.state.text);
    const rawReason = rawEligible ? "" : "Raw takes a single line.";
    body.innerHTML = `
      <form id="builder-form" class="builder-form">
        <label>Prompt
          <textarea id="builder-text" rows="4">${esc(this.state.text)}</textarea>
        </label>
        <label class="builder-raw"><input type="checkbox" id="builder-raw"${this.state.raw ? " checked" : ""}${rawEligible ? "" : " disabled"}> Raw</label>
        <p class="field-hint" id="builder-raw-reason" role="status"${rawReason === "" ? " hidden" : ""}>${esc(rawReason)}</p>
        ${this.scheduledHtml()}
        <p class="sheet-error" id="builder-error" role="alert"${this.state.error === null ? " hidden" : ""}>${esc(this.state.error ?? "")}</p>
        ${this.choiceHtml()}
        ${this.micStatusHtml()}
        <p class="builder-status" id="builder-schedule-status" role="status"${this.state.scheduleStatus === null ? " hidden" : ""}>${esc(this.state.scheduleStatus ?? "")}</p>
      </form>`;
    this.wire();
    this.syncMic();
  }

  // The mic beside Send: only behind the dictation gate (host stt, never
  // a guest, MediaRecorder present). Guests never reach the composer at
  // all; the flag keeps the gate testable and explicit.
  private micHtml(): string {
    if (!micVisible(this.catalog.stt, this.guest)) {
      return "";
    }
    return `<button type="button" id="builder-mic" aria-label="Dictate with microphone">Mic</button>
          <button type="button" id="builder-mic-cancel" hidden>Cancel</button>`;
  }

  private micStatusHtml(): string {
    if (!micVisible(this.catalog.stt, this.guest)) {
      return "";
    }
    return `<p class="builder-status" id="builder-mic-status" role="status" hidden></p>`;
  }

  private syncMic(): void {
    if (this.body === null) {
      return;
    }
    const visible = micVisible(this.catalog.stt, this.guest);
    this.micRendered = visible;
    if (!visible) {
      this.mic?.dispose();
      this.mic = null;
      return;
    }
    if (this.mic === null) {
      this.mic = new MicControl(
        (req, mime, dataB64) => this.callbacks.onTranscribe?.(req, mime, dataB64) ?? false,
      );
    }
    this.mic.bind({
      button: this.body.querySelector<HTMLButtonElement>("#builder-mic"),
      cancel: this.body.querySelector<HTMLButtonElement>("#builder-mic-cancel"),
      status: this.body.querySelector<HTMLElement>("#builder-mic-status"),
      input: this.body.querySelector<HTMLTextAreaElement>("#builder-text"),
    });
  }

  // The session's pending schedules, once the list has loaded with
  // items. Previews are user text: always escaped, never innerHTML raw.
  private scheduledHtml(): string {
    const scheduled = this.state.scheduled;
    if (scheduled === null || scheduled.length === 0) {
      return "";
    }
    const rows = scheduled
      .map(
        (item) => `
          <li class="scheduled-item">
            <span class="scheduled-when">${esc(formatFireAt(item.fireAt))}</span>
            <span class="scheduled-preview">${esc(item.preview)}</span>
            <button type="button" class="secondary" data-schedule-id="${esc(item.id)}">Cancel</button>
          </li>`,
      )
      .join("");
    return `
        <section class="builder-scheduled" id="builder-scheduled">
          <h3>Scheduled for this session</h3>
          <ul class="builder-scheduled-list">${rows}</ul>
        </section>`;
  }

  // The Send choice dialog: Send now or Schedule, with the scheduling
  // date row above the buttons once scheduling starts. While it is open,
  // Send itself is gone, so the schedule path never sends immediately.
  // Closed, the form holds only the one Send button. The mic sits beside
  // Send in both states so dictation is one tap away.
  private choiceHtml(): string {
    if (!this.state.choiceOpen) {
      return `
        <div class="sheet-actions">
          ${this.micHtml()}
          <button type="button" class="primary" id="builder-send">Send</button>
        </div>`;
    }
    return `
        <div class="builder-choice" id="builder-choice" role="dialog" aria-label="Send or schedule">
          ${this.scheduleRowHtml()}
          <div class="sheet-actions">
            ${this.micHtml()}
            ${this.choiceActionsHtml()}
          </div>
        </div>`;
  }

  // The choice buttons: Send now and Schedule side by side, then only the
  // schedule confirm once scheduling starts (no immediate-send button
  // while active). While raw is on, scheduling is disabled: a raw line
  // goes out now, never later. A guest never schedules at all.
  private choiceActionsHtml(): string {
    if (this.guest) {
      return `
          <button type="button" class="primary" id="builder-send-now">Send now</button>
          <button type="button" class="secondary" id="builder-choice-back">Back</button>`;
    }
    if (!this.state.scheduleRow) {
      const scheduleAttrs = this.state.raw ? ` disabled title="${esc(TYPED_NO_SCHEDULE)}"` : "";
      return `
          <button type="button" class="primary" id="builder-send-now">Send now</button>
          <button type="button" class="secondary" id="builder-schedule"${scheduleAttrs}>Schedule</button>
          <button type="button" class="secondary" id="builder-choice-back">Back</button>`;
    }
    return `
          <button type="button" class="primary" id="builder-schedule-confirm">${esc(this.scheduleConfirmLabel())}</button>
          <button type="button" class="secondary" id="builder-choice-back">Back</button>`;
  }

  // The confirm label names the delivery time in the device's own time
  // zone, so what the button says is when the prompt goes out.
  private scheduleConfirmLabel(value?: string): string {
    const at = value === undefined ? toLocalInputValue(new Date(Date.now() + 60 * 60 * 1000)) : value;
    if (at === "") {
      return "Schedule";
    }
    const time = new Date(at).getTime();
    if (Number.isNaN(time)) {
      return "Schedule";
    }
    return `Schedule for ${new Date(at).toLocaleString()}`;
  }

  // The confirm label names the delivery time; re-read the row so a
  // picker commit (change) and typing (input) both stay truthful.
  private refreshScheduleConfirm(): void {
    const input = this.body?.querySelector<HTMLInputElement>("#builder-schedule-at");
    const confirm = this.body?.querySelector("#builder-schedule-confirm");
    if (input && confirm) {
      confirm.textContent = this.scheduleConfirmLabel(input.value);
    }
  }

  // The inline scheduling date: preset to one hour from now, never earlier
  // than the current minute. Rendered above the actions while scheduling.
  private scheduleRowHtml(): string {
    const now = new Date();
    const preset = toLocalInputValue(new Date(now.getTime() + 60 * 60 * 1000));
    return `
        <div class="builder-schedule-row" id="builder-schedule-row"${this.state.scheduleRow ? "" : " hidden"}>
          <label>When
            <input type="datetime-local" id="builder-schedule-at" value="${preset}" min="${toLocalInputValue(now)}">
          </label>
          <p class="field-error" id="builder-schedule-error" role="alert"${this.state.error === null ? " hidden" : ""}>${esc(this.state.error ?? "")}</p>
        </div>`;
  }

  private wire(): void {
    const body = this.body;
    if (!body) {
      return;
    }
    body.querySelector("#builder-form")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      // While scheduling, the keyboard submits a schedule, never a send.
      if (this.state.scheduleRow) {
        this.confirmSchedule();
      } else if (this.state.choiceOpen) {
        this.sendNow();
      } else {
        this.openChoice();
      }
    });
    body.querySelector<HTMLTextAreaElement>("#builder-text")?.addEventListener("input", (ev) => {
      this.state.text = (ev.target as HTMLTextAreaElement).value;
      if (!isSingleLine(this.state.text)) {
        this.state.raw = false;
      }
      this.save();
      this.syncRawRow();
    });
    body.querySelector("#builder-raw")?.addEventListener("change", () => {
      const box = body.querySelector<HTMLInputElement>("#builder-raw");
      const armed = box?.checked === true && isSingleLine(this.state.text);
      this.state.raw = armed;
      if (armed) {
        // Raw and scheduling exclude each other: a raw line goes out now,
        // never later.
        this.state.scheduleRow = false;
      }
      this.save();
      this.render();
    });
    // A guest sends straight away: no Send-or-schedule choice, since a
    // guest never schedules.
    body
      .querySelector("#builder-send")
      ?.addEventListener("click", () => (this.guest ? this.sendNow() : this.openChoice()));
    body.querySelector("#builder-send-now")?.addEventListener("click", () => this.sendNow());
    body.querySelector("#builder-schedule")?.addEventListener("click", () => {
      if (this.state.raw) {
        return;
      }
      // Scheduling and raw exclude each other: opening the row disarms raw.
      this.state.raw = false;
      this.state.scheduleRow = true;
      this.render();
      body.querySelector<HTMLInputElement>("#builder-schedule-at")?.focus();
    });
    body.querySelector("#builder-choice-back")?.addEventListener("click", () => {
      if (this.state.scheduleRow) {
        this.state.scheduleRow = false;
      } else {
        this.state.choiceOpen = false;
      }
      this.render();
    });
    body.querySelector("#builder-schedule-confirm")?.addEventListener("click", () => this.confirmSchedule());
    // The confirm label names the delivery time; keep it truthful while
    // the date changes, whether typed (input) or picked (change).
    body.querySelector<HTMLInputElement>("#builder-schedule-at")?.addEventListener("input", () => this.refreshScheduleConfirm());
    body.querySelector<HTMLInputElement>("#builder-schedule-at")?.addEventListener("change", () => this.refreshScheduleConfirm());
    for (const button of body.querySelectorAll<HTMLButtonElement>("button[data-schedule-id]")) {
      button.addEventListener("click", () => this.cancelScheduled(button.dataset.scheduleId ?? ""));
    }
  }

  // Patch the raw row in place after a keystroke: the checkbox follows
  // eligibility (disarming a choice the text no longer qualifies for)
  // without a focus-dropping repaint.
  private syncRawRow(): void {
    const body = this.body;
    if (!body) {
      return;
    }
    const eligible = isSingleLine(this.state.text);
    const box = body.querySelector<HTMLInputElement>("#builder-raw");
    if (box) {
      box.checked = this.state.raw;
      box.disabled = !eligible;
    }
    const reason = body.querySelector<HTMLElement>("#builder-raw-reason");
    if (reason) {
      const text = eligible ? "" : "Raw takes a single line.";
      reason.textContent = text;
      reason.hidden = text === "";
    }
  }

  private openChoice(): void {
    this.state.error = null;
    this.state.choiceOpen = true;
    this.render();
  }

  // With raw on the line goes out through the input frame with one
  // carriage return — no paste envelope, so a slash command runs. With
  // raw off the text goes out as the plain-text prompt draft. A blank
  // draft sends nothing. A guest has no prompt draft: raw sends with the
  // trailing Enter, plain sends the text as typed, both through the input
  // frame the guard allows.
  private sendNow(): void {
    this.state.error = null;
    if (this.state.text.trim() === "") {
      this.state.error = "Write something first.";
      this.renderErrors();
      return;
    }
    const req = newReqId();
    if (this.guest) {
      const text = this.state.raw ? `${this.state.text}\r` : this.state.text;
      if (!this.callbacks.onSendTyped(text, req)) {
        this.state.error = "Not connected";
        this.renderErrors();
        return;
      }
      this.clear();
      this.close();
      return;
    }
    if (this.state.raw) {
      if (!this.callbacks.onSendTyped(`${this.state.text}\r`, req)) {
        this.state.error = "Not connected";
        this.renderErrors();
        return;
      }
      this.clear();
      this.close();
      return;
    }
    this.state.sendReq = req;
    if (!this.callbacks.onSend(composerDraft(this.state.text), req)) {
      this.state.sendReq = null;
      this.state.error = "Not connected";
      this.renderErrors();
    }
  }

  // Confirm schedules the composer's text for the row's local time, sent
  // as UTC. An empty, unreadable or past value is the sheet's plain error
  // and sends nothing.
  private confirmSchedule(): void {
    this.state.error = null;
    const input = this.body?.querySelector<HTMLInputElement>("#builder-schedule-at");
    const value = input?.value ?? "";
    const at = value === "" ? Number.NaN : new Date(value).getTime();
    if (value === "") {
      this.state.error = "Choose a date and time first.";
      this.renderErrors();
      return;
    }
    if (Number.isNaN(at) || at <= Date.now()) {
      this.state.error = "Pick a time in the future.";
      this.renderErrors();
      return;
    }
    const req = newReqId();
    this.state.scheduleReq = req;
    if (
      !this.callbacks.onSchedule(composerDraft(this.state.text), new Date(value).toISOString(), req)
    ) {
      this.state.scheduleReq = null;
      this.state.error = "Not connected";
      this.renderErrors();
    }
  }

  private cancelScheduled(scheduleId: string): void {
    if (scheduleId === "") {
      return;
    }
    this.state.error = null;
    const req = newReqId();
    this.state.cancelReq = { req, scheduleId };
    if (!this.callbacks.onScheduledCancel(scheduleId, req)) {
      this.state.cancelReq = null;
      this.state.error = "Not connected";
      this.renderErrors();
    }
  }

  // No polling: the list loads on open and after each schedule or cancel.
  private requestScheduledList(): void {
    const req = newReqId();
    this.state.listReq = req;
    if (!this.callbacks.onScheduledList(req)) {
      this.state.listReq = null;
      this.state.error = "Not connected";
      this.renderErrors();
    }
  }

  private renderErrors(): void {
    this.setError("builder-error", this.state.error);
    // The date field carries the same message, so an empty or past time
    // reads as an error where it was picked.
    this.setError("builder-schedule-error", this.state.error);
  }

  private setError(id: string, message: string | null): void {
    const el = this.body?.querySelector<HTMLElement>(`#${id}`);
    if (!el) {
      return;
    }
    el.textContent = message ?? "";
    el.hidden = message === null || message === "";
  }
}
