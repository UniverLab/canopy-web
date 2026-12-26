// SPDX-License-Identifier: Apache-2.0
// The gesture on the key bar's Left and Right keys. A press is one of three:
// a tap (lift before 400 ms, under 10 px of sideways travel) sends one
// arrow; holding still for 400 ms repeats that arrow every 60 ms; reaching
// 10 px of sideways travel turns the press into a slide, which stops any
// repeat for good and sends arrows towards the finger (see arrow-slide.ts).
// `send` gets `first` true for the press's first arrow only: that is the
// one the Ctrl/Shift latch applies to. A repeated or slid press never fires
// a tap on release. Every timer dies with the returned disposer.

import { type ArrowDir, SLIDE_STEP_PX, slideArrows } from "./arrow-slide.js";

export const HOLD_MS = 400;
export const REPEAT_MS = 60;

/** Sends one arrow; `first` marks the press's first arrow (the latch's). */
export type ArrowSend = (dir: ArrowDir, first: boolean) => void;

interface Press {
  pointerId: number;
  pressX: number;
  lastX: number;
  /** Arrows sent so far in this press. */
  sent: number;
  repeating: boolean;
  sliding: boolean;
  /** Slide reference x: moves 10 px per arrow sent. */
  ref: number;
  /** Finger x at the last repeated arrow, the slide's start when one ran. */
  repeatX: number;
}

/** Wires the gesture onto one arrow key; returns the disposer. */
export function attachArrowGesture(
  button: HTMLElement,
  dir: ArrowDir,
  send: ArrowSend,
): () => void {
  let press: Press | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let repeatTimer: ReturnType<typeof setInterval> | null = null;

  const stopRepeat = (): void => {
    if (repeatTimer !== null) {
      clearInterval(repeatTimer);
      repeatTimer = null;
    }
  };

  const clearTimers = (): void => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    stopRepeat();
  };

  const emit = (arrow: ArrowDir): void => {
    if (press === null) {
      return;
    }
    send(arrow, press.sent === 0);
    press.sent += 1;
  };

  const repeatOnce = (): void => {
    if (press === null) {
      return;
    }
    press.repeatX = press.lastX;
    emit(dir);
  };

  const startRepeat = (): void => {
    holdTimer = null;
    if (press === null || press.sliding) {
      return;
    }
    press.repeating = true;
    repeatOnce();
    repeatTimer = setInterval(repeatOnce, REPEAT_MS);
  };

  const moveSlide = (x: number): void => {
    if (press === null) {
      return;
    }
    const step = slideArrows(press.ref, x);
    for (const arrow of step.dirs) {
      emit(arrow);
    }
    press.ref = step.ref;
  };

  const startSlide = (): void => {
    if (press === null) {
      return;
    }
    press.sliding = true;
    press.ref = press.repeating ? press.repeatX : press.pressX;
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    stopRepeat();
  };

  const onDown = (event: PointerEvent): void => {
    if (press !== null) {
      return;
    }
    press = {
      pointerId: event.pointerId,
      pressX: event.clientX,
      lastX: event.clientX,
      sent: 0,
      repeating: false,
      sliding: false,
      ref: event.clientX,
      repeatX: event.clientX,
    };
    button.setPointerCapture(event.pointerId);
    holdTimer = setTimeout(startRepeat, HOLD_MS);
  };

  const onMove = (event: PointerEvent): void => {
    if (press === null || event.pointerId !== press.pointerId) {
      return;
    }
    press.lastX = event.clientX;
    if (!press.sliding && Math.abs(event.clientX - press.pressX) >= SLIDE_STEP_PX) {
      startSlide();
    }
    if (press.sliding) {
      moveSlide(event.clientX);
    }
  };

  const finish = (event: PointerEvent, lifted: boolean): void => {
    if (press === null || event.pointerId !== press.pointerId) {
      return;
    }
    const tap = lifted && !press.repeating && !press.sliding;
    clearTimers();
    press = null;
    if (button.hasPointerCapture(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    if (tap) {
      send(dir, true);
    }
  };

  const onUp = (event: PointerEvent): void => finish(event, true);
  const onCancel = (event: PointerEvent): void => finish(event, false);
  // A long press must not open the browser's context or callout menu.
  const onContext = (event: Event): void => event.preventDefault();

  button.addEventListener("pointerdown", onDown);
  button.addEventListener("pointermove", onMove);
  button.addEventListener("pointerup", onUp);
  button.addEventListener("pointercancel", onCancel);
  button.addEventListener("contextmenu", onContext);

  return () => {
    clearTimers();
    press = null;
    button.removeEventListener("pointerdown", onDown);
    button.removeEventListener("pointermove", onMove);
    button.removeEventListener("pointerup", onUp);
    button.removeEventListener("pointercancel", onCancel);
    button.removeEventListener("contextmenu", onContext);
  };
}
