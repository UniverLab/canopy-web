// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  confirmPasteLines,
  insertPaste,
  isMultiline,
  openPasteBox,
  readClipboardText,
  wrapBracketed,
} from "../src/paste-text.js";

describe("wrapBracketed", () => {
  it("wraps the text in the exact bracketed-paste bytes", () => {
    expect(wrapBracketed("ls")).toBe("\x1b[200~ls\x1b[201~");
    expect(wrapBracketed("a\nb")).toBe("\x1b[200~a\nb\x1b[201~");
    expect(wrapBracketed("")).toBe("\x1b[200~\x1b[201~");
  });
});

describe("isMultiline", () => {
  it("spots every line break shape", () => {
    expect(isMultiline("one")).toBe(false);
    expect(isMultiline("")).toBe(false);
    expect(isMultiline("a\nb")).toBe(true);
    expect(isMultiline("a\rb")).toBe(true);
    expect(isMultiline("a\r\nb")).toBe(true);
  });
});

describe("insertPaste", () => {
  it("writes single lines with no confirm", () => {
    const confirm = vi.fn((): boolean => {
      throw new Error("must not ask");
    });
    const write = vi.fn();
    insertPaste("ls -la", false, confirm, write);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("ls -la");
  });

  it("wraps when the session has bracketed paste on", () => {
    const confirm = vi.fn((): boolean => {
      throw new Error("must not ask");
    });
    const write = vi.fn();
    insertPaste("a\nb", true, confirm, write);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("\x1b[200~a\nb\x1b[201~");
  });

  it("asks once before a multiline paste without bracketed mode", () => {
    const confirm = vi.fn((): boolean => true);
    const write = vi.fn();
    insertPaste("a\nb\nc", false, confirm, write);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("a\nb\nc");
  });

  it("writes nothing when the confirm is declined", () => {
    const write = vi.fn();
    insertPaste("a\nb", false, () => false, write);
    expect(write).not.toHaveBeenCalled();
  });

  it("writes nothing for empty text, without asking", () => {
    const confirm = vi.fn((): boolean => true);
    const write = vi.fn();
    insertPaste("", true, confirm, write);
    insertPaste("", false, confirm, write);
    expect(confirm).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("readClipboardText", () => {
  let prevClipboard: unknown;
  let hadClipboard: boolean;

  beforeEach(() => {
    hadClipboard = "clipboard" in navigator;
    prevClipboard = (navigator as unknown as Record<string, unknown>)["clipboard"];
  });

  afterEach(() => {
    if (hadClipboard) {
      Object.defineProperty(navigator, "clipboard", {
        value: prevClipboard,
        configurable: true,
        writable: true,
      });
    } else {
      delete (navigator as unknown as Record<string, unknown>)["clipboard"];
    }
  });

  const stubClipboard = (clipboard: unknown): void => {
    Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true, writable: true });
  };

  it("returns the clipboard text", async () => {
    stubClipboard({ readText: async (): Promise<string> => "pasted" });
    await expect(readClipboardText()).resolves.toBe("pasted");
  });

  it("returns null when reading is refused, never throwing", async () => {
    stubClipboard({
      readText: async (): Promise<string> => {
        throw new Error("denied");
      },
    });
    await expect(readClipboardText()).resolves.toBeNull();
  });

  it("returns null without a clipboard at all", async () => {
    stubClipboard(undefined);
    await expect(readClipboardText()).resolves.toBeNull();
  });
});

describe("openPasteBox", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("inserts the hand pasted text through the same rule, then closes", () => {
    const written: string[] = [];
    openPasteBox(document.body, {
      bracketed: () => false,
      confirm: () => true,
      write: (text) => written.push(text),
    });
    const area = document.querySelector<HTMLTextAreaElement>("#paste-text");
    expect(area).not.toBeNull();
    area!.value = "hand pasted";
    document.querySelector<HTMLFormElement>("#paste-form")!.requestSubmit();
    expect(written).toEqual(["hand pasted"]);
    expect(document.querySelector("#paste-form")).toBeNull();
  });

  it("wraps the box text when bracketed paste is on", () => {
    const written: string[] = [];
    openPasteBox(document.body, {
      bracketed: () => true,
      confirm: () => {
        throw new Error("must not ask");
      },
      write: (text) => written.push(text),
    });
    document.querySelector<HTMLTextAreaElement>("#paste-text")!.value = "a\nb";
    document.querySelector<HTMLFormElement>("#paste-form")!.requestSubmit();
    expect(written).toEqual(["\x1b[200~a\nb\x1b[201~"]);
  });
});

describe("confirmPasteLines", () => {
  it("names the line count and returns the answer", () => {
    const seen: string[] = [];
    const holder = globalThis as unknown as { confirm?: (message: string) => boolean };
    const prev = holder.confirm;
    holder.confirm = (message) => {
      seen.push(message);
      return true;
    };
    try {
      expect(confirmPasteLines("a\nb\nc")).toBe(true);
      expect(seen).toEqual(["Paste 3 lines into the session?"]);
    } finally {
      holder.confirm = prev;
    }
  });

  it("fails closed with no dialog available", () => {
    const holder = globalThis as unknown as { confirm?: (message: string) => boolean };
    const prev = holder.confirm;
    holder.confirm = undefined;
    try {
      expect(confirmPasteLines("a\nb")).toBe(false);
    } finally {
      holder.confirm = prev;
    }
  });
});
