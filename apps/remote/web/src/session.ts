// SPDX-License-Identifier: Apache-2.0
// The open session: attach on open, detach on leave, and the terminal
// feed. The snapshot redraws the terminal and sets the sequence floor;
// only out frames with a greater seq are applied, so a reconnect's fresh
// snapshot never duplicates output. Out frames that arrive before the
// snapshot wait in a bounded buffer instead of racing it.

import type { JoinedSnapshot } from "./channel.js";
import {
  buildAttach,
  buildDetach,
  buildInput,
  buildInputText,
  buildKill,
  buildPromptDraft,
  buildPromptSchedule,
  buildResize,
  buildResizeRelease,
  buildScheduledCancel,
  buildScheduledList,
} from "./protocol.js";
import { encodeTranscribeCancel, encodeTranscribeParts } from "./transcribe-frames.js";
import type { OutFrame, PromptDraft } from "./protocol.js";
import { buildQuickPrompt, buildQuickPrompts } from "./protocol-quick.js";

export interface SessionTerminal {
  write: (data: Uint8Array) => void;
  clear: () => void;
}

export interface SessionCallbacks {
  send: (data: string) => boolean;
  terminal: () => SessionTerminal | null;
  onExited?: (id: string, code: number) => void;
}

const MAX_PENDING_OUT = 200;

export class SessionController {
  private readonly callbacks: SessionCallbacks;
  private openId: string | null = null;
  private snapshotSeq = -1;
  private snapshotSeen = false;
  private pending: OutFrame[] = [];

  constructor(callbacks: SessionCallbacks) {
    this.callbacks = callbacks;
  }

  get sessionId(): string | null {
    return this.openId;
  }

  open(id: string): void {
    if (this.openId !== null && this.openId !== id) {
      this.callbacks.send(buildDetach(this.openId));
    }
    this.openId = id;
    this.snapshotSeq = -1;
    this.snapshotSeen = false;
    this.pending = [];
    this.callbacks.send(buildAttach(id));
  }

  // After a reconnect the same attach runs again; the fresh snapshot
  // redraws the terminal and its seq drops every stale out frame.
  reattach(): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildAttach(this.openId));
  }

  close(): void {
    if (this.openId !== null) {
      this.callbacks.send(buildDetach(this.openId));
    }
    this.openId = null;
    this.snapshotSeq = -1;
    this.snapshotSeen = false;
    this.pending = [];
  }

  sendInputText(text: string): boolean {
    if (this.openId === null || text === "") {
      return false;
    }
    return this.callbacks.send(buildInputText(this.openId, text));
  }

  sendInputBytes(bytes: Uint8Array): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildInput(this.openId, bytes));
  }

  // The Prompt Builder path: the host composes the final text from the
  // draft, so the browser never reimplements canopy's prompt rules.
  sendPromptDraft(draft: PromptDraft, req: string): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildPromptDraft(req, this.openId, draft));
  }

  // Browser dictation: captured audio goes out over this same E2E
  // channel as a transcribe frame — never through a Worker — and the
  // host answers transcribed{req,text}. Channel-level, not session-bound.
  // Every part goes out in order; false as soon as one fails to send.
  sendTranscribe(req: string, mime: string, dataB64: string): boolean {
    for (const frame of encodeTranscribeParts(req, mime, dataB64)) {
      if (!this.callbacks.send(frame)) {
        return false;
      }
    }
    return true;
  }

  sendTranscribeCancel(req: string): boolean {
    return this.callbacks.send(encodeTranscribeCancel(req));
  }

  // The Builder's scheduling path: the same draft, delivered at fireAt.
  sendPromptSchedule(draft: PromptDraft, fireAt: string, req: string): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildPromptSchedule(req, this.openId, draft, fireAt));
  }

  sendScheduledList(req: string): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildScheduledList(req, this.openId));
  }

  sendScheduledCancel(scheduleId: string, req: string): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildScheduledCancel(req, this.openId, scheduleId));
  }

  // The host's quick prompts are not tied to a session: the list needs no
  // open session, a send names the open one.
  sendQuickPromptsList(req: string): boolean {
    return this.callbacks.send(buildQuickPrompts(req));
  }

  sendQuickPrompt(name: string, req: string): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildQuickPrompt(req, this.openId, name));
  }

  // The size path: the device asserts its PTY size for the open
  // session — the cols × rows that fit its own panel.
  sendResize(cols: number, rows: number): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildResize(this.openId, cols, rows));
  }

  // The session view's Close: the host ends the session itself, so every
  // attached device sees exited and session_removed. False with no open
  // session or no channel — the caller shows "Not connected".
  kill(req: string): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildKill(req, this.openId));
  }

  // Leaving the session: give the size back so the host's own TUI
  // re-asserts its size at once.
  releaseSize(): boolean {
    if (this.openId === null) {
      return false;
    }
    return this.callbacks.send(buildResizeRelease(this.openId));
  }

  handleSnapshot(snapshot: JoinedSnapshot): void {
    if (this.openId === null || snapshot.id !== this.openId) {
      return;
    }
    const terminal = this.callbacks.terminal();
    if (!terminal) {
      return;
    }
    // The channel already decoded the parts: bytes written as they came.
    terminal.clear();
    this.snapshotSeq = snapshot.seq;
    this.snapshotSeen = true;
    terminal.write(snapshot.data);
    this.drainPending(terminal);
  }

  handleOut(frame: OutFrame): void {
    if (this.openId === null || frame.id !== this.openId) {
      return;
    }
    if (!this.snapshotSeen) {
      this.pending.push(frame);
      if (this.pending.length > MAX_PENDING_OUT) {
        this.pending.splice(0, this.pending.length - MAX_PENDING_OUT);
      }
      return;
    }
    if (frame.seq <= this.snapshotSeq) {
      return;
    }
    this.callbacks.terminal()?.write(frame.data);
  }

  handleExited(id: string, code: number): void {
    if (this.openId === null || id !== this.openId) {
      return;
    }
    this.callbacks.onExited?.(id, code);
  }

  private drainPending(terminal: SessionTerminal): void {
    const frames = this.pending
      .filter((frame) => frame.seq > this.snapshotSeq)
      .sort((a, b) => a.seq - b.seq);
    this.pending = [];
    for (const frame of frames) {
      terminal.write(frame.data);
    }
  }
}
