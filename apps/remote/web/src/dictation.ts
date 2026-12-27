// SPDX-License-Identifier: Apache-2.0
// Browser dictation for the Prompt Builder on a phone:
// tap-to-start / tap-to-stop audio capture through MediaRecorder, sent as
// a `transcribe` frame over the existing E2E WebRTC DataChannel. The host
// answers `transcribed{req,text}` from its own BYO STT; the text always
// lands in a textarea for review, never straight into the terminal PTY.
// Zero Worker audio traffic, zero audio libraries: native MediaRecorder only.

import { newReqId } from "./protocol.js";

/** The MIME candidates, best first: Opus in WebM, plain WebM, then MP4 (Safari). */
export const DICTATION_MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"] as const;

/** A tap that runs past this stops itself and sends: two minutes of audio. */
export const DICTATION_MAX_SECONDS = 120;

/** Blobs over this never leave the device: rejected with an inline message. */
export const DICTATION_MAX_BYTES = 2 * 1024 * 1024;

/** How often the live elapsed timer repaints while recording. */
const TICK_MS = 500;

type RecorderStatics = {
  isTypeSupported?: (mime: string) => boolean;
};

function recorderCtor(): (new (...args: never[]) => MediaRecorder) & RecorderStatics | null {
  const ctor = (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  return typeof ctor === "function"
    ? (ctor as (new (...args: never[]) => MediaRecorder) & RecorderStatics)
    : null;
}

/** True while the browser can capture audio at all. */
export function mediaRecorderAvailable(): boolean {
  return recorderCtor() !== null;
}

/** The best supported capture MIME, or null when the browser supports none. */
export function pickMime(): string | null {
  const ctor = recorderCtor();
  if (ctor === null || typeof ctor.isTypeSupported !== "function") {
    return null;
  }
  for (const mime of DICTATION_MIMES) {
    try {
      if (ctor.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // A picky implementation: try the next candidate.
    }
  }
  return null;
}

/**
 * The single mic-visibility gate the Prompt Builder uses: an explicit host
 * opt-in, never a guest, and a browser that can actually capture.
 */
export function micVisible(stt: boolean, guest: boolean): boolean {
  return stt === true && !guest && mediaRecorderAvailable();
}

/** Base64 without the data-URL envelope; blobs over the cap reject before sending. */
export async function blobToB64(blob: Blob): Promise<string> {
  if (blob.size > DICTATION_MAX_BYTES) {
    throw new Error("Recording exceeds the 2 MiB limit; try a shorter message.");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

function stopStream(stream: MediaStream | null): void {
  if (stream === null) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Already stopped: still counts as released.
    }
  }
}

export interface DictationEvents {
  /** Repaint the timer; fires on start, every tick, and every exit. */
  onState: () => void;
  /** Stop won: the audio, ready to send as one transcribe frame. */
  onData: (mime: string, dataB64: string) => void;
  onError: (message: string) => void;
  /** The recording's stream once capture starts; null on every exit, before its tracks stop. */
  onStream(stream: MediaStream | null): void;
}

/**
 * One capture: start on tap, stopAndSend on the second tap (or the 120 s
 * cap), cancel to discard. Every exit — stop, cancel, dispose — releases
 * every MediaStreamTrack at once.
 */
export class Dictation {
  private readonly events: DictationEvents;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mime = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private sendAfterStop = false;
  private state = false;
  private starting = false;
  private generation = 0;

  constructor(events: DictationEvents) {
    this.events = events;
  }

  get recording(): boolean {
    return this.state;
  }

  /** Whole seconds since the tap, for the live timer. */
  elapsedSeconds(): number {
    if (!this.state) {
      return 0;
    }
    return Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000));
  }

  async start(): Promise<void> {
    if (this.state || this.starting) {
      return;
    }
    const mime = pickMime();
    if (mime === null) {
      this.events.onError("Recording is not supported in this browser; use the keyboard instead.");
      return;
    }
    const gen = this.generation;
    this.starting = true;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (this.generation === gen) {
        this.starting = false;
        this.events.onError("Microphone unavailable; check the browser permission and try again.");
      }
      return;
    }
    if (this.generation !== gen) {
      // Cancelled or disposed while the permission prompt was open.
      stopStream(stream);
      return;
    }
    this.starting = false;
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: mime });
    } catch {
      stopStream(stream);
      this.events.onError("Recording is not supported in this browser; use the keyboard instead.");
      return;
    }
    this.stream = stream;
    this.recorder = recorder;
    this.chunks = [];
    this.mime = mime;
    this.sendAfterStop = false;
    recorder.ondataavailable = (ev: BlobEvent): void => {
      if (ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };
    recorder.onstop = (): void => {
      void this.finish();
    };
    this.startedAt = Date.now();
    this.state = true;
    this.timer = setInterval(() => {
      if (this.elapsedSeconds() >= DICTATION_MAX_SECONDS) {
        this.stopAndSend();
        return;
      }
      this.events.onState();
    }, TICK_MS);
    try {
      recorder.start();
    } catch {
      this.release();
      this.events.onError("Recording is not supported in this browser; use the keyboard instead.");
      return;
    }
    this.events.onStream(stream);
    this.events.onState();
  }

  /** The second tap: stop, release the mic, and send what was captured. */
  stopAndSend(): void {
    if (!this.state) {
      return;
    }
    this.sendAfterStop = true;
    this.halt();
  }

  /** Discard: stop, release the mic, and send nothing. */
  cancel(): void {
    this.generation += 1;
    this.starting = false;
    if (!this.state) {
      return;
    }
    this.sendAfterStop = false;
    this.halt();
  }

  /** Unmount: like cancel — release everything, send nothing. */
  dispose(): void {
    this.generation += 1;
    this.starting = false;
    this.sendAfterStop = false;
    this.halt();
  }

  private halt(): void {
    const recorder = this.recorder;
    const stream = this.stream;
    const shouldSend = this.sendAfterStop;
    this.clearTimer();
    this.state = false;
    this.stream = null;
    this.recorder = null;
    if (!shouldSend) {
      this.chunks = [];
    }
    this.events.onStream(null);
    this.events.onState();
    try {
      if (recorder !== null && recorder.state !== "inactive") {
        recorder.stop();
      } else if (shouldSend) {
        // Already inactive with audio pending (a double tap racing the
        // cap): finish directly instead of waiting for an onstop.
        void this.finish();
      }
    } catch {
      // A recorder that refuses to stop cannot flush a recording.
      this.sendAfterStop = false;
      this.chunks = [];
    } finally {
      // Release every MediaStreamTrack synchronously on stop, cancel, and dispose.
      stopStream(stream);
    }
  }

  private async finish(): Promise<void> {
    const send = this.sendAfterStop;
    this.sendAfterStop = false;
    if (!send) {
      return;
    }
    const blob = new Blob(this.chunks, { type: this.mime });
    this.chunks = [];
    let dataB64: string;
    try {
      dataB64 = await blobToB64(blob);
    } catch (err) {
      this.events.onError(err instanceof Error ? err.message : "Could not read the recording.");
      return;
    }
    // The host matches the bare type: "audio/webm;codecs=opus" is refused.
    this.events.onData(this.mime.split(";", 1)[0] ?? this.mime, dataB64);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private release(): void {
    this.clearTimer();
    this.state = false;
    this.events.onStream(null);
    stopStream(this.stream);
    this.stream = null;
    this.recorder = null;
    this.events.onState();
  }
}

/** The elements a mic control paints: the toggle, the discard, the timer line, the target. */
export interface MicSlots {
  button: HTMLButtonElement | null;
  cancel: HTMLButtonElement | null;
  status: HTMLElement | null;
  input: HTMLTextAreaElement | null;
}

function formatElapsed(totalSeconds: number): string {
  const capped = Math.min(totalSeconds, DICTATION_MAX_SECONDS);
  return `${Math.floor(capped / 60)}:${String(capped % 60).padStart(2, "0")}`;
}

/**
 * The mic button beside a Send: owns the Dictation, the pending transcribe
 * reqs, and the timer/error line. handleTranscribed consumes only its own
 * reqs and appends the text to the bound textarea for review — it never
 * sends anything to the terminal.
 */
export class MicControl {
  private readonly send: (req: string, mime: string, dataB64: string) => boolean;
  private readonly dictation: Dictation;
  private readonly pending = new Set<string>();
  private slots: MicSlots | null = null;
  private error: string | null = null;

  constructor(send: (req: string, mime: string, dataB64: string) => boolean) {
    this.send = send;
    this.dictation = new Dictation({
      onState: () => this.paint(),
      onData: (mime, dataB64) => {
        const req = newReqId();
        this.pending.add(req);
        if (!this.send(req, mime, dataB64)) {
          this.pending.delete(req);
          this.fail("Not connected");
          return;
        }
        this.paint();
      },
      onError: (message) => this.fail(message),
      onStream: () => undefined,
    });
  }

  get recording(): boolean {
    return this.dictation.recording;
  }

  bind(slots: MicSlots): void {
    this.unbind();
    this.slots = slots;
    slots.button?.addEventListener("click", this.onMicTap);
    slots.cancel?.addEventListener("click", this.onCancelTap);
    this.paint();
  }

  /**
   * A `transcribed` reply: true when it answers this control's pending
   * request — the text lands in the textarea for review, nothing is sent.
   */
  handleTranscribed(req: string, text: string): boolean {
    if (!this.pending.has(req)) {
      return false;
    }
    this.pending.delete(req);
    const input = this.slots?.input;
    if (input !== null && input !== undefined) {
      const prior = input.value;
      input.value = prior === "" || /[\s\n]$/.test(prior) ? prior + text : `${prior} ${text}`;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.paint();
    return true;
  }

  /**
   * An `error` reply matching a pending transcribe req: clear it and
   * show the host's message inline. True when consumed.
   */
  handleError(req: string | null, message: string): boolean {
    if (req === null || !this.pending.has(req)) {
      return false;
    }
    this.pending.delete(req);
    this.fail(message);
    return true;
  }

  dispose(): void {
    this.dictation.dispose();
    this.pending.clear();
    this.unbind();
  }

  private unbind(): void {
    this.slots?.button?.removeEventListener("click", this.onMicTap);
    this.slots?.cancel?.removeEventListener("click", this.onCancelTap);
    this.slots = null;
  }

  private readonly onMicTap = (): void => {
    this.error = null;
    if (this.dictation.recording) {
      this.dictation.stopAndSend();
      this.paint();
      return;
    }
    void this.dictation.start();
  };

  private readonly onCancelTap = (): void => {
    this.error = null;
    this.dictation.cancel();
    this.paint();
  };

  private fail(message: string): void {
    this.error = message;
    this.paint();
  }

  private paint(): void {
    const slots = this.slots;
    if (slots === null) {
      return;
    }
    const recording = this.dictation.recording;
    if (slots.button !== null) {
      slots.button.disabled = false;
      slots.button.setAttribute("aria-pressed", recording ? "true" : "false");
      slots.button.textContent = recording ? "Stop" : "Mic";
      slots.button.setAttribute(
        "aria-label",
        recording ? "Stop recording and send for transcription" : "Dictate with microphone",
      );
    }
    if (slots.cancel !== null) {
      slots.cancel.hidden = !recording;
    }
    if (slots.status !== null) {
      if (this.error !== null) {
        slots.status.textContent = this.error;
        slots.status.hidden = false;
      } else if (recording) {
        slots.status.textContent =
          `${formatElapsed(this.dictation.elapsedSeconds())} recording — tap Stop to send`;
        slots.status.hidden = false;
      } else {
        slots.status.textContent = "";
        slots.status.hidden = true;
      }
    }
  }
}
