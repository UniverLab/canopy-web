// SPDX-License-Identifier: Apache-2.0
// The guest's terminal controls: the owner's row and float with no fork,
// the guest-only font size (8 to 28 px in steps of 1, remembered per
// browser, never sent), the first-open fit at or below 16 px, the
// read-only toggle hiding Keys/Builder/Paste at once, the guest Builder
// sending typed text with or without Enter while asking the host for
// nothing, and the copy sheet trimming pasted-in trailing spaces.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogStore } from "../src/catalog.js";
import {
  guestControlsHtml,
  measureGuestCell,
  wireGuestTermControls,
} from "../src/guest-term-controls.js";
import type { GuestTermControls } from "../src/guest-term-controls.js";
import {
  GUEST_FONT_MAX,
  GUEST_FONT_MIN,
  fitGuestFontSize,
  readGuestFontSize,
  writeGuestFontSize,
} from "../src/terminal-prefs.js";
import { termControlsHtml, termLatestHtml } from "../src/term-controls.js";
import type { TerminalView } from "../src/terminal.js";

class FakeView {
  cols = 80;
  rows = 24;
  fontSizes: number[] = [];
  guestSelects = 0;
  scrolledToLatest = 0;
  text = "";
  selection = "";
  private selectionListeners: (() => void)[] = [];
  getSelection = (): string => this.selection;
  onSelectionChange = (callback: () => void): (() => void) => {
    this.selectionListeners.push(callback);
    return () => {};
  };
  isFollowing = true;
  isAlternate = false;
  pendingUpSteps = 0;
  bracketedPasteOn = (): boolean => false;
  bufferText = (): string => this.text;
  scrollToLatest = (): void => {
    this.scrolledToLatest += 1;
  };
  setFontSize = (px: number): void => {
    this.fontSizes.push(px);
  };
  setGuestSelect = (): void => {
    this.guestSelects += 1;
  };
  get size(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows };
  }
  asView(): TerminalView {
    return this as unknown as TerminalView;
  }
}

interface Setup {
  root: HTMLDivElement;
  view: FakeView;
  sent: string[];
  controls: GuestTermControls;
  catalog: CatalogStore;
}

function paintShell(root: HTMLElement): void {
  root.innerHTML = `
    <div class="term-stage">
      <div class="term-pane" id="term-pane"></div>
      <button type="button" id="term-copy-float" hidden></button>
      <button type="button" id="term-latest" hidden></button>
    </div>
    ${termControlsHtml()}
    <div class="keybar" id="keybar"></div>`;
}

function setup(opts: { readOnly?: boolean; cols?: number; paneWidth?: number } = {}): Setup {
  const root = document.createElement("div");
  document.body.appendChild(root);
  paintShell(root);
  const pane = root.querySelector<HTMLElement>("#term-pane");
  if (pane && opts.paneWidth !== undefined) {
    Object.defineProperty(pane, "clientWidth", { value: opts.paneWidth, configurable: true });
  }
  const view = new FakeView();
  if (opts.cols !== undefined) {
    view.cols = opts.cols;
  }
  const sent: string[] = [];
  const catalog = new CatalogStore();
  const readOnly = opts.readOnly ?? false;
  const controls = wireGuestTermControls(root, {
    terminalView: () => view.asView(),
    isReadOnly: () => readOnly,
    catalog,
    sendText: (text) => {
      sent.push(text);
      return true;
    },
    measureCell: (px) => px * 0.6,
  });
  return { root, view, sent, controls, catalog };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: fine)" }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("guestControlsHtml", () => {
  it("is the owner's row plus the owner's float, with no fork", () => {
    expect(guestControlsHtml()).toBe(`${termControlsHtml()}${termLatestHtml()}`);
  });

  it("holds smaller, larger, Keys, Builder, Copy, Paste in the owner's order", () => {
    const { root } = setup();
    const order = [...root.querySelectorAll(".term-controls button")]
      .filter((button) => !(button as HTMLButtonElement).hidden)
      .map((button) => button.id);
    expect(order.slice(0, 6)).toEqual([
      "term-zoom-out",
      "term-zoom-in",
      "term-keys",
      "term-builder",
      "term-copy",
      "term-paste",
    ]);
    for (const button of root.querySelectorAll(".term-controls button")) {
      expect(button.getAttribute("aria-label"), button.id).toBeTruthy();
    }
  });
});

describe("guest font size", () => {
  it("steps 1 px at a time inside 8 to 28 and remembers the size", () => {
    const { root, view, sent } = setup();
    const zoomIn = root.querySelector<HTMLButtonElement>("#term-zoom-in");
    const zoomOut = root.querySelector<HTMLButtonElement>("#term-zoom-out");
    zoomIn?.click();
    zoomIn?.click();
    zoomIn?.click();
    expect(view.fontSizes).toEqual([15, 16, 17]);
    expect(readGuestFontSize()).toBe(17);
    zoomOut?.click();
    expect(view.fontSizes.at(-1)).toBe(16);
    // Zooming never sends: no text, no size, no grid touch of any kind.
    expect(sent).toEqual([]);
  });

  it("clamps at 8 and 28 and disables the spent button", () => {
    writeGuestFontSize(GUEST_FONT_MAX);
    const { root, view } = setup();
    // A remembered size applies on the first mount, not on a press.
    expect(view.fontSizes).toEqual([]);
    // At the maximum the + button is disabled: pressing it does nothing.
    expect(root.querySelector<HTMLButtonElement>("#term-zoom-in")?.disabled).toBe(true);
    root.querySelector<HTMLButtonElement>("#term-zoom-in")?.click();
    expect(view.fontSizes).toEqual([]);
    root.querySelector<HTMLButtonElement>("#term-zoom-out")?.click();
    expect(view.fontSizes).toEqual([GUEST_FONT_MAX - 1]);
    expect(root.querySelector<HTMLButtonElement>("#term-zoom-in")?.disabled).toBe(false);
    for (let i = 0; i < 40; i += 1) {
      root.querySelector<HTMLButtonElement>("#term-zoom-out")?.click();
    }
    expect(view.fontSizes.at(-1)).toBe(GUEST_FONT_MIN);
    expect(readGuestFontSize()).toBe(GUEST_FONT_MIN);
    expect(root.querySelector<HTMLButtonElement>("#term-zoom-out")?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>("#term-zoom-in")?.disabled).toBe(false);
  });

  it("clamps a stored size into range and forgets garbage", () => {
    writeGuestFontSize(200);
    expect(readGuestFontSize()).toBe(GUEST_FONT_MAX);
    writeGuestFontSize(2);
    expect(readGuestFontSize()).toBe(GUEST_FONT_MIN);
    localStorage.setItem("canopy.remote.term.guestFont", "large");
    expect(readGuestFontSize()).toBeNull();
  });
});

describe("fitGuestFontSize", () => {
  const cell = (px: number): number => px * 0.6;

  it("takes the largest size at or below 16 that fits the columns", () => {
    // 80 cols at 0.6 px per px: 16 px needs 768, 10 px needs 480.
    expect(fitGuestFontSize(800, 80, cell)).toBe(16);
    expect(fitGuestFontSize(500, 80, cell)).toBe(10);
  });

  it("falls back to 8 when even 8 px overflows, and on bad input", () => {
    expect(fitGuestFontSize(10, 80, cell)).toBe(8);
    expect(fitGuestFontSize(0, 80, cell)).toBe(8);
    expect(fitGuestFontSize(800, 0, cell)).toBe(8);
    expect(
      fitGuestFontSize(800, 80, () => {
        throw new Error("no canvas");
      }),
    ).toBe(8);
  });

  it("measures a real cell off a canvas without throwing", () => {
    const px = measureGuestCell(14);
    expect(px).toBeGreaterThan(0);
    expect(fitGuestFontSize(800, 80, measureGuestCell)).toBeLessThanOrEqual(16);
  });
});

describe("terminalMounted", () => {
  it("fits the host's columns on the first open and reapplies the size later", () => {
    const { controls, view } = setup({ cols: 80, paneWidth: 500 });
    controls.terminalMounted();
    // 80 cols at the stub cell: 10 px is the largest that fits 500.
    expect(view.fontSizes).toEqual([10]);
    controls.terminalMounted();
    expect(view.fontSizes).toEqual([10, 10]);
  });

  it("prefers a remembered size over the fit", () => {
    writeGuestFontSize(22);
    const { controls, view } = setup({ cols: 80, paneWidth: 40 });
    controls.terminalMounted();
    expect(view.fontSizes).toEqual([22]);
  });

  it("arms the drag selection under a fine pointer only", () => {
    const fine = setup();
    fine.controls.terminalMounted();
    expect(fine.view.guestSelects).toBe(1);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const coarse = setup();
    coarse.controls.terminalMounted();
    expect(coarse.view.guestSelects).toBe(0);
  });
});

describe("read-only", () => {
  it("hides Keys, Builder and Paste at once, and returns them at once", () => {
    const { root, controls } = setup();
    for (const id of ["#term-keys", "#term-builder", "#term-paste"]) {
      expect(root.querySelector<HTMLElement>(id)?.hidden, id).toBe(false);
    }
    controls.setReadOnly(true);
    for (const id of ["#term-keys", "#term-builder", "#term-paste", "#keybar"]) {
      expect(root.querySelector<HTMLElement>(id)?.hidden, id).toBe(true);
    }
    // Zoom, Copy and the latest float always stay.
    for (const id of ["#term-zoom-in", "#term-zoom-out", "#term-copy"]) {
      expect(root.querySelector<HTMLElement>(id)?.hidden, id).toBe(false);
    }
    controls.setReadOnly(false);
    for (const id of ["#term-keys", "#term-builder", "#term-paste"]) {
      expect(root.querySelector<HTMLElement>(id)?.hidden, id).toBe(false);
    }
  });

  it("sends nothing while read-only, and the builder stays shut", () => {
    const { root, sent } = setup({ readOnly: true });
    root.querySelector<HTMLButtonElement>("#term-paste")?.click();
    expect(sent).toEqual([]);
  });
});

describe("guest builder", () => {
  const openBuilder = (root: HTMLElement): void => {
    root.querySelector<HTMLButtonElement>("#term-builder")?.click();
    expect(root.querySelector("#builder-text")).not.toBeNull();
  };

  it("offers the multi-line box with no catalogue, files, skills or prompts", () => {
    const { root, controls } = setup();
    controls.terminalMounted();
    openBuilder(root);
    expect(root.querySelector("#builder-schedule")).toBeNull();
    expect(root.querySelector("#builder-mic")).toBeNull();
    expect(root.querySelector("#builder-error")?.textContent).toBe("");
  });

  it("sends plain text as typed, and raw text with Enter", () => {
    const { root, sent } = setup();
    openBuilder(root);
    const area = root.querySelector<HTMLTextAreaElement>("#builder-text");
    area!.value = "hello guest";
    area!.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector<HTMLButtonElement>("#builder-send")?.click();
    expect(sent).toEqual(["hello guest"]);
    // Sent closes the sheet.
    expect(root.querySelector("#builder-text")).toBeNull();
    // Raw takes a single line and appends the Enter.
    openBuilder(root);
    const again = root.querySelector<HTMLTextAreaElement>("#builder-text");
    again!.value = "ls";
    again!.dispatchEvent(new Event("input", { bubbles: true }));
    const raw = root.querySelector<HTMLInputElement>("#builder-raw");
    expect(raw?.disabled).toBe(false);
    raw!.checked = true;
    raw!.dispatchEvent(new Event("change", { bubbles: true }));
    root.querySelector<HTMLButtonElement>("#builder-send")?.click();
    expect(sent).toEqual(["hello guest", "ls\r"]);
  });

  it("keeps the draft across closes and sends nothing blank", () => {
    const { root, sent } = setup();
    openBuilder(root);
    const area = root.querySelector<HTMLTextAreaElement>("#builder-text");
    area!.value = "drafted";
    area!.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector<HTMLButtonElement>(".sheet-close")?.click();
    openBuilder(root);
    expect(root.querySelector<HTMLTextAreaElement>("#builder-text")?.value).toBe("drafted");
    const blank = root.querySelector<HTMLTextAreaElement>("#builder-text");
    blank!.value = "   ";
    blank!.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector<HTMLButtonElement>("#builder-send")?.click();
    expect(sent).toEqual([]);
    expect(root.querySelector("#builder-text")).not.toBeNull();
  });
});

describe("guest copy and paste", () => {
  it("trims trailing spaces and drops trailing blank lines from the sheet", () => {
    const { root, view } = setup();
    view.text = "code   \n\n";
    root.querySelector<HTMLButtonElement>("#term-copy")?.click();
    expect(root.querySelector<HTMLTextAreaElement>("#term-copy-text")?.value).toBe("code");
  });

  it("pastes the clipboard as input while writable", async () => {
    const { root, sent } = setup();
    Object.defineProperty(navigator, "clipboard", {
      value: { readText: async (): Promise<string> => "from keys" },
      configurable: true,
      writable: true,
    });
    try {
      root.querySelector<HTMLButtonElement>("#term-paste")?.click();
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      expect(sent).toEqual(["from keys"]);
    } finally {
      delete (navigator as unknown as Record<string, unknown>)["clipboard"];
    }
  });
});
