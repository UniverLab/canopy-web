// SPDX-License-Identifier: Apache-2.0
// Running an HTML file that has scripts. The still view stays the default:
// a file with a <script> element or an on* attribute gets an Enable JS
// button over it. Enabling swaps the still view for an iframe with
// sandbox="allow-scripts" on /run/ (its own policy, public/_headers), and
// hands it the HTML by postMessage once the frame says it is listening.
// Disable JS, a file change or a close removes the frame; the Remote's
// origin never reaches the page.

import "./shelf-viewer-run.css";

const READY_TIMEOUT_MS = 5000;
const RUN_NOTE = "This page runs without internet access";
const COULD_NOT_RUN = "This page could not be run.";

/**
 * True when the HTML has a script element or an on* attribute. The parse is
 * inert (DOMParser runs nothing and loads nothing), so it is safe on any file.
 */
export function htmlRunnable(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (doc.querySelector("script")) {
    return true;
  }
  return Array.from(doc.querySelectorAll("*")).some((el) =>
    Array.from(el.attributes).some((attr) => attr.name.startsWith("on")),
  );
}

/** The Enable/Disable JS button and the running frame, on top of the still view. */
export class ViewerRun {
  private stage: HTMLElement | null = null;
  private still: HTMLElement | null = null;
  private button: HTMLButtonElement | null = null;
  private note: HTMLElement | null = null;
  private frame: HTMLIFrameElement | null = null;
  private html = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onMessage = (ev: MessageEvent): void => this.accept(ev);

  /** Adds the button and the note to the stage; `still` is the frame it covers. */
  attach(stage: HTMLElement, still: HTMLElement): void {
    const button = document.createElement("button");
    button.type = "button";
    button.id = "shelf-viewer-run";
    button.textContent = "Enable JS";
    button.hidden = true;
    button.addEventListener("click", () => this.toggle());
    const note = document.createElement("p");
    note.className = "viewer-run-note";
    note.id = "shelf-viewer-run-note";
    note.hidden = true;
    stage.append(button, note);
    this.stage = stage;
    this.still = still;
    this.button = button;
    this.note = note;
  }

  /**
   * The file on screen was rendered: any run ends. With HTML given, the
   * button comes back once the text shows scripts and the file is still the
   * one on screen (`stillShown`).
   */
  offer(blob: Blob | null, stillShown: () => boolean, autoRun = false): void {
    this.stop();
    if (this.button) {
      this.button.hidden = true;
    }
    if (!blob) {
      return;
    }
    void blob.text().then((html) => {
      if (!stillShown() || !htmlRunnable(html)) {
        return;
      }
      this.html = html;
      if (this.button) {
        this.button.hidden = false;
      }
      if (autoRun) {
        this.run();
      }
    });
  }

  /**
   * Removes the running frame and brings the still view back. The note goes
   * too, even when the frame was already gone (a timed-out run leaves one).
   * Idempotent.
   */
  stop(): void {
    this.clearTimer();
    window.removeEventListener("message", this.onMessage);
    if (this.frame) {
      this.frame.remove();
      this.frame = null;
      if (this.still) {
        this.still.hidden = false;
      }
    }
    if (this.note) {
      this.note.hidden = true;
    }
    if (this.button) {
      this.button.textContent = "Enable JS";
    }
  }

  private toggle(): void {
    if (this.frame) {
      this.stop();
    } else {
      this.run();
    }
  }

  private run(): void {
    const stage = this.stage;
    const still = this.still;
    if (!stage || !still) {
      return;
    }
    const frame = document.createElement("iframe");
    frame.className = "viewer-run";
    frame.id = "shelf-viewer-run-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.src = "/run/";
    still.hidden = true;
    stage.append(frame);
    this.frame = frame;
    if (this.button) {
      this.button.textContent = "Disable JS";
      this.button.focus();
    }
    if (this.note) {
      this.note.textContent = RUN_NOTE;
      this.note.hidden = false;
    }
    window.addEventListener("message", this.onMessage);
    this.timer = setTimeout(() => this.timedOut(), READY_TIMEOUT_MS);
  }

  /** Only the running frame's own "ready", once: then the HTML goes over. */
  private accept(ev: MessageEvent): void {
    const frame = this.frame;
    if (!frame || ev.source !== frame.contentWindow || ev.data?.t !== "ready") {
      return;
    }
    this.clearTimer();
    window.removeEventListener("message", this.onMessage);
    // The frame's origin is opaque, so the target is "*"; the frame only
    // ever gets this one message, and it reads nothing of ours back.
    frame.contentWindow?.postMessage({ t: "html", html: this.html }, "*");
  }

  private timedOut(): void {
    this.stop();
    if (this.note) {
      this.note.textContent = COULD_NOT_RUN;
      this.note.hidden = false;
    }
  }

  private clearTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
