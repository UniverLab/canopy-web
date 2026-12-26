// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachArrowGesture, HOLD_MS, REPEAT_MS } from "../src/keybar-arrows.js";
import type { ArrowDir } from "../src/arrow-slide.js";

type Sent = { dir: ArrowDir; first: boolean };

function pointer(type: string, x: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, clientX: x });
  return event;
}

describe("attachArrowGesture", () => {
  let button: HTMLButtonElement;
  let sent: Sent[];
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    button = document.createElement("button");
    button.setPointerCapture = () => {};
    button.hasPointerCapture = () => true;
    button.releasePointerCapture = () => {};
    document.body.appendChild(button);
    sent = [];
    dispose = attachArrowGesture(button, "left", (dir, first) => sent.push({ dir, first }));
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("sends one arrow on a quick tap, the first carrying the latch", () => {
    button.dispatchEvent(pointer("pointerdown", 100));
    vi.advanceTimersByTime(100);
    button.dispatchEvent(pointer("pointerup", 101));
    expect(sent).toEqual([{ dir: "left", first: true }]);
  });

  it("repeats the arrow every 60 ms from 400 ms, and stops on lift", () => {
    button.dispatchEvent(pointer("pointerdown", 100));
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(REPEAT_MS * 3);
    expect(sent).toHaveLength(4);
    button.dispatchEvent(pointer("pointerup", 100));
    vi.advanceTimersByTime(1000);
    // A repeated press never also fires the tap on release.
    expect(sent).toHaveLength(4);
    expect(sent.map((s) => s.first)).toEqual([true, false, false, false]);
  });

  it("turns into a slide at 10 px and stops the repeat for good", () => {
    button.dispatchEvent(pointer("pointerdown", 100));
    vi.advanceTimersByTime(HOLD_MS);
    expect(sent).toHaveLength(1);
    button.dispatchEvent(pointer("pointermove", 112));
    // Repeat ref was 100 (no move during the hold): 112 is 12 px, one Right.
    expect(sent.at(-1)).toEqual({ dir: "right", first: false });
    const count = sent.length;
    vi.advanceTimersByTime(REPEAT_MS * 5);
    expect(sent).toHaveLength(count);
    button.dispatchEvent(pointer("pointerup", 112));
    expect(sent).toHaveLength(count);
  });

  it("does not tap when a press slides before lift", () => {
    button.dispatchEvent(pointer("pointerdown", 100));
    button.dispatchEvent(pointer("pointermove", 125));
    button.dispatchEvent(pointer("pointerup", 125));
    expect(sent.map((s) => s.dir)).toEqual(["right", "right"]);
    expect(sent[0]?.first).toBe(true);
    expect(sent[1]?.first).toBe(false);
  });

  it("sends nothing on cancel and clears every timer", () => {
    button.dispatchEvent(pointer("pointerdown", 100));
    button.dispatchEvent(pointer("pointercancel", 100));
    vi.advanceTimersByTime(2000);
    expect(sent).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears every timer on dispose, even mid-repeat", () => {
    button.dispatchEvent(pointer("pointerdown", 100));
    vi.advanceTimersByTime(HOLD_MS + REPEAT_MS);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
    const count = sent.length;
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(count);
    // Re-assign so afterEach's call is a harmless second dispose.
    dispose = () => {};
  });
});
