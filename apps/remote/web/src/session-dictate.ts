// SPDX-License-Identifier: Apache-2.0
// Dictation into the open session: the Dictate button records, a second tap
// sends the audio to the host's STT, and the text is inserted into the
// session where the recording started, never submitted. Text that comes
// back after the person moved to another session is held in the bar (Copy
// or Discard) and is never written to a different session. The bar also
// carries the recording timer, Cancel while busy, and the error line.

import { DICTATION_MAX_SECONDS, Dictation } from "./dictation.js";
import { MicLevel } from "./mic-level.js";
import { newReqId } from "./protocol.js";

export interface SessionDictateCallbacks {
  /** Send one recording as transcribe parts; false when nothing went out. */
  send: (req: string, mime: string, dataB64: string) => boolean;
  /** Tell the host to drop an in-flight transcription. */
  cancel: (req: string) => boolean;
  /** Insert text into the open session's input, without submitting it. */
  insert: (text: string) => void;
  /** The session the route has open now, or null. */
  openId: () => string | null;
  /** Dictation may start: the host transcribes, not a guest, the browser records. */
  allowed: () => boolean;
  /** True while that session still takes input (it has not exited). */
  isLive: (sessionId: string) => boolean;
}

interface HeldText {
  text: string;
  sessionId: string;
}

/** The bar's markup, rendered over the terminal pane's bottom edge. */
export function termDictateHtml(): string {
  return `
        <div class="term-dictate" id="term-dictate-bar" role="status" hidden>
          <span class="term-dictate-status" id="term-dictate-status"></span>
          <span class="term-dictate-level" id="term-dictate-level" aria-hidden="true" hidden><span class="term-dictate-level-fill"></span></span>
          <button type="button" id="term-dictate-stop" aria-label="Stop and transcribe" hidden>Stop</button>
          <button type="button" id="term-dictate-cancel" hidden>Cancel</button>
          <button type="button" id="term-dictate-copy" hidden>Copy</button>
          <button type="button" id="term-dictate-discard" hidden>Discard</button>
          <button type="button" id="term-dictate-close" hidden>Close</button>
        </div>`;
}

function formatElapsed(totalSeconds: number): string {
  const capped = Math.min(totalSeconds, DICTATION_MAX_SECONDS);
  return `${Math.floor(capped / 60)}:${String(capped % 60).padStart(2, "0")}`;
}

export class SessionDictation {
  private readonly callbacks: SessionDictateCallbacks;
  private readonly dictation: Dictation;
  // The session the current recording started in (cleared on any stop).
  private tapSession: string | null = null;
  // The session a stopped recording belongs to, until its audio is ready.
  private stopSession: string | null = null;
  // Requests in flight: req → the session the text must land in.
  private readonly pending = new Map<string, string>();
  private held: HeldText | null = null;
  private error: string | null = null;
  private root: HTMLElement | null = null;
  private unbindBar: (() => void) | null = null;
  // The live level meter for the stream being recorded; null when idle.
  private level: MicLevel | null = null;

  constructor(callbacks: SessionDictateCallbacks) {
    this.callbacks = callbacks;
    this.dictation = new Dictation({
      onState: () => this.onDictationState(),
      onData: (mime, dataB64) => this.sendAudio(mime, dataB64),
      onError: (message) => this.fail(message),
      onStream: (stream) => this.onStream(stream),
    });
  }

  get recording(): boolean {
    return this.dictation.recording;
  }

  /** The Dictate button: the first tap starts, the second stops and sends. */
  tap(): void {
    if (!this.callbacks.allowed()) {
      return;
    }
    this.error = null;
    if (this.dictation.recording) {
      this.stopSession = this.tapSession;
      this.tapSession = null;
      this.dictation.stopAndSend();
      this.paint();
      return;
    }
    const open = this.callbacks.openId();
    if (open === null) {
      return;
    }
    this.tapSession = open;
    void this.dictation.start();
  }

  /** The bar's Cancel: drop the recording and any transcription in flight. */
  cancel(): void {
    this.error = null;
    this.discardRecording();
    for (const req of this.pending.keys()) {
      this.callbacks.cancel(req);
    }
    this.pending.clear();
    this.paint();
  }

  /**
   * Stop the microphone and discard the recording, sending nothing. Used
   * when the session view detaches, the page hides or the connection drops.
   * A transcription already in flight still lands where it belongs.
   */
  discardRecording(): void {
    this.tapSession = null;
    this.stopSession = null;
    this.dictation.cancel();
  }

  /** A `transcribed` reply: true when it answers one of this route's requests. */
  handleTranscribed(req: string, text: string): boolean {
    const sessionId = this.pending.get(req);
    if (sessionId === undefined) {
      return false;
    }
    this.pending.delete(req);
    if (sessionId === this.callbacks.openId() && this.callbacks.isLive(sessionId)) {
      this.callbacks.insert(text);
    } else {
      this.held = { text, sessionId };
    }
    this.paint();
    return true;
  }

  /** An `error` reply for one of this route's requests: show it, insert nothing. */
  handleError(req: string | null, message: string): boolean {
    if (req === null || !this.pending.has(req)) {
      return false;
    }
    this.pending.delete(req);
    this.fail(message);
    return true;
  }

  /**
   * The session view left (or its session was removed): the recording is
   * discarded, but transcriptions in flight still land, held in the bar for
   * their own session, and held text stays until Copy or Discard.
   */
  onLeave(): void {
    this.discardRecording();
    this.error = null;
    this.paint();
  }

  /** Wire the bar and the Dictate button under root; repaints at once. */
  bind(root: HTMLElement): void {
    this.unbind();
    this.root = root;
    const bar = root.querySelector<HTMLElement>("#term-dictate-bar");
    if (bar) {
      const onClick = (ev: Event): void => this.onBarClick(ev);
      bar.addEventListener("click", onClick);
      this.unbindBar = () => bar.removeEventListener("click", onClick);
    }
    this.paint();
  }

  /** The route re-rendered or is going away: stop painting into the old DOM. */
  unbind(): void {
    this.unbindBar?.();
    this.unbindBar = null;
    this.root = null;
  }

  private sendAudio(mime: string, dataB64: string): void {
    const sessionId = this.stopSession;
    this.stopSession = null;
    if (sessionId === null) {
      // Cancelled or discarded while the audio was being prepared.
      return;
    }
    const req = newReqId();
    // Registered first: an answer can arrive before send returns.
    this.pending.set(req, sessionId);
    if (!this.callbacks.send(req, mime, dataB64)) {
      this.pending.delete(req);
      this.fail("Not connected");
      return;
    }
    this.paint();
  }

  // A stop the button did not make (the two-minute cap) ends the recording
  // in the same session it started in, so its audio is still sent there.
  private onDictationState(): void {
    if (!this.dictation.recording && this.tapSession !== null) {
      this.stopSession = this.tapSession;
      this.tapSession = null;
    }
    this.paint();
  }

  private fail(message: string): void {
    this.error = message;
    this.paint();
  }

  // Meter the recording's own stream; null (every exit) stops and hides it.
  private onStream(stream: MediaStream | null): void {
    if (stream === null) {
      this.level?.stop();
      this.level = null;
      this.resetLevel();
      return;
    }
    this.level?.stop();
    this.level = new MicLevel(stream, (value) => this.onLevel(value));
  }

  private onLevel(value: number): void {
    const parts = this.levelParts();
    if (parts === null) {
      return;
    }
    parts.band.hidden = false;
    parts.fill.style.transform = `scaleX(${value})`;
  }

  private resetLevel(): void {
    const parts = this.levelParts();
    if (parts === null) {
      return;
    }
    parts.band.hidden = true;
    parts.fill.style.transform = "scaleX(0)";
  }

  private levelParts(): { band: HTMLElement; fill: HTMLElement } | null {
    const band = this.root?.querySelector<HTMLElement>("#term-dictate-level") ?? null;
    const fill = band?.querySelector<HTMLElement>(".term-dictate-level-fill") ?? null;
    return band && fill ? { band, fill } : null;
  }

  private onBarClick(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest("#term-dictate-stop")) {
      // The same stop as the second tap on the Dictate button.
      if (this.dictation.recording) {
        this.tap();
      }
    } else if (target.closest("#term-dictate-cancel")) {
      this.cancel();
    } else if (target.closest("#term-dictate-copy")) {
      this.copyHeld();
    } else if (target.closest("#term-dictate-discard")) {
      this.held = null;
      this.paint();
    } else if (target.closest("#term-dictate-close")) {
      this.error = null;
      this.paint();
    }
  }

  private copyHeld(): void {
    const text = this.held?.text ?? "";
    if (text === "") {
      return;
    }
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard;
    clipboard?.writeText(text).catch(() => undefined);
  }

  private paint(): void {
    const root = this.root;
    if (root === null) {
      return;
    }
    this.paintButton(root);
    const bar = root.querySelector<HTMLElement>("#term-dictate-bar");
    if (bar === null) {
      return;
    }
    const busy = this.pending.size > 0;
    const recording = this.dictation.recording;
    const held = this.held !== null && !recording && !busy;
    const showing = this.error !== null || recording || busy || held;
    bar.hidden = !showing;
    this.setText(root, "#term-dictate-status", this.statusText(recording, busy, held));
    this.setHidden(root, "#term-dictate-stop", !recording);
    this.setHidden(root, "#term-dictate-cancel", !(recording || busy));
    this.setHidden(root, "#term-dictate-copy", !held);
    this.setHidden(root, "#term-dictate-discard", !held);
    this.setHidden(root, "#term-dictate-close", this.error === null);
  }

  private statusText(recording: boolean, busy: boolean, held: boolean): string {
    if (this.error !== null) {
      return this.error;
    }
    if (recording) {
      return `Recording ${formatElapsed(this.dictation.elapsedSeconds())}`;
    }
    if (busy) {
      return "Transcribing…";
    }
    if (held) {
      return "Transcript for another session";
    }
    return "";
  }

  private paintButton(root: HTMLElement): void {
    const button = root.querySelector<HTMLButtonElement>("#term-dictate");
    button?.setAttribute("aria-pressed", this.dictation.recording ? "true" : "false");
  }

  private setText(root: HTMLElement, selector: string, text: string): void {
    const el = root.querySelector<HTMLElement>(selector);
    if (el) {
      el.textContent = text;
    }
  }

  private setHidden(root: HTMLElement, selector: string, hidden: boolean): void {
    const el = root.querySelector<HTMLElement>(selector);
    if (el) {
      el.hidden = hidden;
    }
  }
}
