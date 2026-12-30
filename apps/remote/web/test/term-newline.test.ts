// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { handleNewlineKeydown } from "../src/term-newline.js";

const key = (over: object) => ({
  type: "keydown",
  key: "Enter",
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  preventDefault: vi.fn(),
  ...over,
});

describe("handleNewlineKeydown", () => {
  it.each([{ shiftKey: true }, { ctrlKey: true }])("sends ESC CR once for %o", (mods) => {
    const send = vi.fn();
    const ev = key(mods);
    expect(handleNewlineKeydown(ev, send)).toBe(false);
    expect(send.mock.calls).toEqual([["\x1b\r"]]);
    expect(ev.preventDefault).toHaveBeenCalled();
  });

  it.each([
    {},
    { key: "a", shiftKey: true },
    { type: "keyup", shiftKey: true },
    { altKey: true, shiftKey: true },
    { shiftKey: true, isComposing: true },
  ])("leaves %o to xterm", (over) => {
    const send = vi.fn();
    expect(handleNewlineKeydown(key(over), send)).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});
