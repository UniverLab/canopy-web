// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS, REPEAT_MS } from "../src/keybar-arrows.js";
import { attachHoldRepeat } from "../src/keybar-hold.js";

function pointer(type: string, pointerId = 1): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId });
  return event;
}

describe("attachHoldRepeat", () => {
  let button: HTMLButtonElement;
  let sent: number;
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    button = document.createElement("button");
    button.setPointerCapture = () => {};
    document.body.appendChild(button);
    sent = 0;
    button.addEventListener("click", () => (sent += 1));
    dispose = attachHoldRepeat(button, () => (sent += 1));
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("leaves a tap to the button's click", () => {
    button.dispatchEvent(pointer("pointerdown"));
    vi.advanceTimersByTime(HOLD_MS - 1);
    button.dispatchEvent(pointer("pointerup"));
    button.click();
    vi.advanceTimersByTime(1000);
    expect(sent).toBe(1);
  });

  it("repeats while held and swallows the click of the lift", () => {
    button.dispatchEvent(pointer("pointerdown"));
    vi.advanceTimersByTime(HOLD_MS + REPEAT_MS * 5);
    expect(sent).toBe(6);
    button.dispatchEvent(pointer("pointerup"));
    button.click();
    vi.advanceTimersByTime(1000);
    expect(sent).toBe(6);
    // Without a pointer press in between, the next click counts again.
    button.click();
    expect(sent).toBe(7);
  });

  it("still taps after a held press whose lift fired no click", () => {
    button.dispatchEvent(pointer("pointerdown"));
    vi.advanceTimersByTime(HOLD_MS);
    button.dispatchEvent(pointer("pointerup"));
    button.dispatchEvent(pointer("pointerdown"));
    button.dispatchEvent(pointer("pointerup"));
    button.click();
    expect(sent).toBe(2);
  });

  it("stops on cancel, ignores a second finger and dies with the disposer", () => {
    button.dispatchEvent(pointer("pointerdown"));
    vi.advanceTimersByTime(HOLD_MS);
    button.dispatchEvent(pointer("pointerup", 2));
    vi.advanceTimersByTime(REPEAT_MS);
    expect(sent).toBe(2);
    button.dispatchEvent(pointer("pointercancel"));
    vi.advanceTimersByTime(1000);
    expect(sent).toBe(2);
    button.dispatchEvent(pointer("pointerdown"));
    vi.advanceTimersByTime(HOLD_MS);
    dispose();
    vi.advanceTimersByTime(1000);
    expect(sent).toBe(3);
  });
});
