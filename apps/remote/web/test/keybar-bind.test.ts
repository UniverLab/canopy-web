// SPDX-License-Identifier: Apache-2.0
// The shared key bar wiring, as the owner's and the guest's views use it:
// the latch applies to a press's first arrow only, Home and End follow the
// session's application cursor mode, and a read-only view sends nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindKeyBar, type KeyBarWiring } from "../src/keybar-bind.js";
import { ModifierLatches } from "../src/modifiers.js";

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function pointer(type: string, x: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, clientX: x });
  return event;
}

describe("bindKeyBar", () => {
  let bar: HTMLElement;
  let sent: string[];
  let latches: ModifierLatches;
  let appCursor: boolean;
  let admit: boolean;
  let dispose: () => void;

  const button = (id: string): HTMLButtonElement => {
    const el = bar.querySelector<HTMLButtonElement>(`button.key[data-key="${id}"]`);
    if (!el) {
      throw new Error(`missing key ${id}`);
    }
    return el;
  };

  const wire = (): void => {
    const wiring: KeyBarWiring = {
      bar,
      latches,
      send: (bytes) => sent.push(decode(bytes)),
      terminal: () => null,
      focusForLatch: () => {},
      appCursorOn: () => appCursor,
      admit: () => admit,
    };
    dispose = bindKeyBar(wiring);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom and happy-dom lack pointer capture; the gesture only needs no-ops.
    HTMLElement.prototype.setPointerCapture = () => {};
    HTMLElement.prototype.hasPointerCapture = () => true;
    HTMLElement.prototype.releasePointerCapture = () => {};
    bar = document.createElement("div");
    document.body.appendChild(bar);
    sent = [];
    latches = new ModifierLatches();
    appCursor = false;
    admit = true;
    wire();
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("sends a tapped arrow with the armed Ctrl latch, then releases it", () => {
    button("ctrl").click();
    button("left").dispatchEvent(pointer("pointerdown", 100));
    button("left").dispatchEvent(pointer("pointerup", 100));
    expect(sent).toEqual(["\x1b[1;5D"]);
    expect(latches.hasLatch).toBe(false);
  });

  it("applies the latch to a repeat's first arrow only", () => {
    button("shift").click();
    button("right").dispatchEvent(pointer("pointerdown", 100));
    vi.advanceTimersByTime(400 + 60 * 2);
    button("right").dispatchEvent(pointer("pointerup", 100));
    expect(sent).toEqual(["\x1b[1;2C", "\x1b[C", "\x1b[C"]);
    expect(latches.hasLatch).toBe(false);
  });

  it("applies the latch to a slide's first arrow only", () => {
    button("ctrl").click();
    button("left").dispatchEvent(pointer("pointerdown", 100));
    button("left").dispatchEvent(pointer("pointermove", 125));
    button("left").dispatchEvent(pointer("pointerup", 125));
    expect(sent).toEqual(["\x1b[1;5C", "\x1b[C"]);
  });

  it("sends Home and End as ESC [ H / F, or ESC O H / F in application cursor mode", () => {
    button("home").click();
    button("end").click();
    appCursor = true;
    button("home").click();
    button("end").click();
    expect(sent).toEqual(["\x1b[H", "\x1b[F", "\x1bOH", "\x1bOF"]);
  });

  it("sends the Home key with an armed Shift in the xterm form, and releases the latch", () => {
    button("shift").click();
    button("home").click();
    expect(sent).toEqual(["\x1b[1;2H"]);
    expect(latches.hasLatch).toBe(false);
  });

  it("starts a new line for Shift then Enter, and the next Enter submits", () => {
    button("shift").click();
    button("enter").click();
    button("enter").click();
    expect(sent).toEqual(["\x1b\r", "\r"]);
    expect(latches.hasLatch).toBe(false);
  });

  it("sends nothing from a read-only view, and arms no latch", () => {
    admit = false;
    button("ctrl").click();
    expect(latches.ctrl).toBe(false);
    button("end").click();
    button("left").dispatchEvent(pointer("pointerdown", 100));
    button("left").dispatchEvent(pointer("pointerup", 100));
    expect(sent).toEqual([]);
  });

  it("stops the arrow timers when disposed mid-repeat", () => {
    button("right").dispatchEvent(pointer("pointerdown", 100));
    vi.advanceTimersByTime(400 + 60);
    dispose();
    const count = sent.length;
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
    dispose = () => {};
  });
});
