// SPDX-License-Identifier: Apache-2.0
// Holding a key bar key repeats it, as the phone's own keyboard does. A tap
// stays the button's click; a press held for HOLD_MS sends the key and then
// again every REPEAT_MS until the finger lifts. The click that ends a held
// press is swallowed, so lifting never sends one key more. Every timer dies
// with the returned disposer.

import { HOLD_MS, REPEAT_MS } from "./keybar-arrows.js";

/** Wires hold-to-repeat onto one ordinary key; returns the disposer. */
export function attachHoldRepeat(button: HTMLElement, send: () => void): () => void {
  let pointerId: number | null = null;
  let repeated = false;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let repeatTimer: ReturnType<typeof setInterval> | null = null;

  const stop = (): void => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (repeatTimer !== null) {
      clearInterval(repeatTimer);
      repeatTimer = null;
    }
    pointerId = null;
  };

  const startRepeat = (): void => {
    holdTimer = null;
    repeated = true;
    send();
    repeatTimer = setInterval(send, REPEAT_MS);
  };

  const onDown = (event: PointerEvent): void => {
    if (pointerId !== null) {
      return;
    }
    pointerId = event.pointerId;
    repeated = false;
    button.setPointerCapture(event.pointerId);
    holdTimer = setTimeout(startRepeat, HOLD_MS);
  };

  const onEnd = (event: PointerEvent): void => {
    if (event.pointerId === pointerId) {
      stop();
    }
  };

  const onClick = (event: Event): void => {
    if (repeated) {
      repeated = false;
      event.stopImmediatePropagation();
    }
  };
  // A long press must not open the browser's context or callout menu.
  const onContext = (event: Event): void => event.preventDefault();

  button.addEventListener("pointerdown", onDown);
  button.addEventListener("pointerup", onEnd);
  button.addEventListener("pointercancel", onEnd);
  button.addEventListener("lostpointercapture", onEnd);
  button.addEventListener("click", onClick, { capture: true });
  button.addEventListener("contextmenu", onContext);

  return () => {
    stop();
    button.removeEventListener("pointerdown", onDown);
    button.removeEventListener("pointerup", onEnd);
    button.removeEventListener("pointercancel", onEnd);
    button.removeEventListener("lostpointercapture", onEnd);
    button.removeEventListener("click", onClick, { capture: true });
    button.removeEventListener("contextmenu", onContext);
  };
}
