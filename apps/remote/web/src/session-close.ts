// SPDX-License-Identifier: Apache-2.0
// The session view's Close button two-tap confirm: the first tap arms
// the "Close?" confirm for four seconds, the second sends kill{req,id}
// and holds the button disabled until the host answers or the session
// leaves. A send that never left re-arms with "Not connected".

import { icon } from "./icons-dom.js";
import { newReqId } from "./protocol.js";

export interface SessionCloseDeps {
  /** The session view's root: the button and the exit badge live in it. */
  root: () => HTMLElement;
  /**
   * The Close button's second tap: send kill{req,id} for the open
   * session. False when nothing went out — the route says "Not
   * connected" and re-arms the confirm.
   */
  onKill: (req: string) => boolean;
  /** Paint the exit badge's text (the session's end state). */
  exitText: (text: string) => void;
}

/** The Close button's confirm window and the kill{req} in flight. */
export class SessionClose {
  // closeTimer runs the 4 s window, killReq names the kill{req} in
  // flight so its error can find it.
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private killReq: string | null = null;

  constructor(private readonly deps: SessionCloseDeps) {}

  /** The Close button's tap: arm the confirm, or send the kill. */
  tap(): void {
    const button = this.deps.root().querySelector<HTMLButtonElement>("#session-close");
    if (button === null || button.disabled) {
      return;
    }
    if (this.closeTimer === null) {
      this.arm();
      return;
    }
    globalThis.clearTimeout(this.closeTimer);
    this.closeTimer = null;
    button.disabled = true;
    const req = newReqId();
    // Set before the send: a fast host answers ok/exited/session_removed
    // or the error synchronously, and the reply must find its req.
    this.killReq = req;
    if (this.deps.onKill(req)) {
      return;
    }
    this.killReq = null;
    this.deps.exitText("Not connected");
    this.arm();
  }

  /**
   * An error frame matching the pending kill's req: the button re-arms
   * and the host's message lands on the exit badge. True when consumed.
   */
  consumeError(req: string | null, message: string): boolean {
    if (this.killReq === null || req !== this.killReq) {
      return false;
    }
    this.killReq = null;
    this.disarm();
    this.deps.exitText(message);
    return true;
  }

  /** True while this device's kill is still in flight; then cleared. */
  takePending(): boolean {
    const pending = this.killReq !== null;
    this.killReq = null;
    return pending;
  }

  /** Tear down: drop the confirm window and forget the kill in flight. */
  reset(): void {
    if (this.closeTimer !== null) {
      globalThis.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.killReq = null;
  }

  private arm(): void {
    const button = this.deps.root().querySelector<HTMLButtonElement>("#session-close");
    if (button === null) {
      return;
    }
    button.disabled = false;
    button.classList.add("confirm");
    button.innerHTML = `${icon("x")}<span>Close?</span>`;
    this.closeTimer = globalThis.setTimeout(() => this.disarm(), 4000);
  }

  private disarm(): void {
    if (this.closeTimer !== null) {
      globalThis.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    const button = this.deps.root().querySelector<HTMLButtonElement>("#session-close");
    if (button === null) {
      return;
    }
    button.classList.remove("confirm");
    button.innerHTML = icon("x");
    button.disabled = false;
  }
}
