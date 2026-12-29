// SPDX-License-Identifier: Apache-2.0
// The guest's drag selection and copy key: dragging over the terminal
// selects through xterm (the program gets no drag), a click and the wheel
// are untouched, Ctrl/Cmd+C copies a selection and sends nothing, and
// Ctrl+C without one goes through as the interrupt.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TerminalView } from "../src/terminal.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";

class FakeHandle implements TerminalHandle {
  fontSizes: number[] = [];
  selects: { column: number; row: number; length: number }[] = [];
  selectLineRanges: { start: number; end: number }[] = [];
  resizes: { cols: number; rows: number }[] = [];
  selection = "";
  private inputListeners: ((text: string) => void)[] = [];

  write = (): void => {};
  clear = (): void => {};
  focus = (): void => {};
  blur = (): void => {};
  scrollToBottom = (): void => {};
  isAtBottom = (): boolean => true;
  onUserInput = (callback: (text: string) => void): (() => void) => {
    this.inputListeners.push(callback);
    return () => {};
  };
  onScroll = (): (() => void) => () => {};
  onReady = (callback: () => void): (() => void) => {
    callback();
    return () => {};
  };
  getSelection = (): string => this.selection;
  onSelectionChange = (): (() => void) => () => {};
  bufferText = (): string => "";
  resize = (cols: number, rows: number): void => {
    this.resizes.push({ cols, rows });
  };
  setFontSize = (px: number): void => {
    this.fontSizes.push(px);
  };
  select = (column: number, row: number, length: number): void => {
    this.selects.push({ column, row, length });
  };
  selectLines = (start: number, end: number): void => {
    this.selectLineRanges.push({ start, end });
  };
  selectionBaseRow?: () => number;
  dispose = (): void => {};
}

interface Setup {
  view: TerminalView;
  handle: FakeHandle;
  screen: HTMLElement;
  host: HTMLElement;
}

async function setup(): Promise<Setup> {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  let handle: FakeHandle | null = null;
  const factory: TerminalFactory = () => {
    handle = new FakeHandle();
    return handle;
  };
  const view = new TerminalView(factory, { onUserInput: () => {} });
  view.mount(parent, 80, 24);
  const host = parent.querySelector<HTMLElement>(".term-host");
  if (!host) {
    throw new Error("missing .term-host");
  }
  // The real xterm screen: 800 px wide, 20 px rows, laid out at the origin.
  const screen = document.createElement("div");
  screen.className = "xterm-screen";
  Object.defineProperty(screen, "scrollWidth", { value: 800, configurable: true });
  Object.defineProperty(screen, "offsetHeight", { value: 480, configurable: true });
  screen.getBoundingClientRect = () =>
    ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 480, width: 800, height: 480 }) as DOMRect;
  host.appendChild(screen);
  // The terminal opens behind the font gate: wait for it before sizing.
  await view.ready();
  // The guest's own size first, so the refit below measures the screen.
  view.setFontSize(14);
  view.setGuestSelect(true);
  if (!handle) {
    throw new Error("no handle");
  }
  return { view, handle, screen, host };
}

function mouseDown(target: Element, x: number, y: number): void {
  target.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: x, clientY: y, bubbles: true }));
}

function mouseMove(x: number, y: number): void {
  document.dispatchEvent(
    new MouseEvent("mousemove", { buttons: 1, clientX: x, clientY: y, bubbles: true }),
  );
}

function mouseUp(): void {
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

let copied: string | null;
let prevExecCommand: typeof document.execCommand | undefined;
let prevClipboard: unknown;
let hadClipboard: boolean;

beforeEach(() => {
  copied = null;
  prevExecCommand = document.execCommand;
  document.execCommand = ((command: string): boolean => {
    if (command === "copy") {
      copied = document.querySelector("textarea")?.value ?? null;
    }
    return true;
  }) as typeof document.execCommand;
  // happy-dom ships a clipboard that swallows writes: hide it so the copy
  // falls back to the textarea path the test observes.
  hadClipboard = "clipboard" in navigator;
  prevClipboard = (navigator as unknown as Record<string, unknown>)["clipboard"];
  Object.defineProperty(navigator, "clipboard", {
    value: undefined,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  if (prevExecCommand === undefined) {
    delete (document as unknown as Record<string, unknown>)["execCommand"];
  } else {
    document.execCommand = prevExecCommand;
  }
  if (hadClipboard) {
    Object.defineProperty(navigator, "clipboard", {
      value: prevClipboard,
      configurable: true,
      writable: true,
    });
  } else {
    delete (navigator as unknown as Record<string, unknown>)["clipboard"];
  }
  document.body.innerHTML = "";
});

describe("setFontSize", () => {
  it("applies the face without touching the grid and fixes the scale at 1", async () => {
    const { view, handle } = await setup();
    expect(handle.fontSizes).toEqual([14]);
    expect(handle.resizes).toEqual([]);
    view.setFontSize(20);
    expect(handle.fontSizes).toEqual([14, 20]);
    expect(handle.resizes).toEqual([]);
  });
});

describe("setGuestSelect", () => {
  it("selects one row exactly through xterm once the pointer leaves the cell", async () => {
    const { handle, screen } = await setup();
    mouseDown(screen, 12, 22);
    // A jitter inside the anchor cell selects nothing.
    mouseMove(14, 24);
    expect(handle.selects).toEqual([]);
    mouseMove(35, 22);
    expect(handle.selects).toEqual([{ column: 1, row: 1, length: 2 }]);
    expect(handle.selectLineRanges).toEqual([]);
    mouseUp();
  });

  it("selects whole rows across a multi-row drag", async () => {
    const { handle, screen } = await setup();
    mouseDown(screen, 12, 22);
    mouseMove(35, 48);
    expect(handle.selects).toEqual([]);
    expect(handle.selectLineRanges).toEqual([{ start: 1, end: 2 }]);
    mouseUp();
  });

  it("ignores presses outside the screen and moves with no button", async () => {
    const { view, handle, screen, host } = await setup();
    host.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientX: 12, clientY: 22, bubbles: true }),
    );
    mouseMove(135, 22);
    // A right button never arms a selection either.
    screen.dispatchEvent(
      new MouseEvent("mousedown", { button: 2, clientX: 12, clientY: 22, bubbles: true }),
    );
    mouseMove(135, 22);
    expect(handle.selects).toEqual([]);
    expect(handle.selectLineRanges).toEqual([]);
    mouseUp();
    view.dispose();
  });

  it("selects buffer rows under scrollback", async () => {
    const { handle, screen } = await setup();
    handle.selectionBaseRow = () => 5;
    mouseDown(screen, 12, 22);
    mouseMove(35, 22);
    expect(handle.selects).toEqual([{ column: 1, row: 6, length: 2 }]);
    mouseUp();
  });

  it("replays a click for the program and selects nothing", async () => {
    const { handle, screen } = await setup();
    let presses = 0;
    screen.addEventListener("mousedown", () => {
      presses += 1;
    });
    mouseDown(screen, 12, 22);
    mouseUp();
    // The press reaches the program as it does today. No drag, no selection.
    expect(presses).toBe(1);
    expect(handle.selects).toEqual([]);
    expect(handle.selectLineRanges).toEqual([]);
  });

  it("selects a real drag without the program seeing its moves", async () => {
    const { handle, screen } = await setup();
    let presses = 0;
    let moves = 0;
    screen.addEventListener("mousedown", () => {
      presses += 1;
    });
    screen.addEventListener("mousemove", () => {
      moves += 1;
    });
    mouseDown(screen, 12, 22);
    // The move is dispatched on the screen so it travels the way the
    // program's own listeners would see it.
    screen.dispatchEvent(
      new MouseEvent("mousemove", { buttons: 1, clientX: 35, clientY: 22, bubbles: true }),
    );
    mouseUp();
    // The press starts the drag as it does today; the drag's moves stop at
    // the document, so the program gets no drag and the text is selected.
    expect(presses).toBe(1);
    expect(moves).toBe(0);
    expect(handle.selects).toHaveLength(1);
  });

  it("stops selecting once turned off or disposed", async () => {
    const { view, handle, screen } = await setup();
    view.setGuestSelect(false);
    mouseDown(screen, 12, 22);
    mouseMove(35, 22);
    expect(handle.selects).toEqual([]);
    mouseUp();
    view.setGuestSelect(true);
    mouseDown(screen, 12, 22);
    mouseMove(35, 22);
    expect(handle.selects).toHaveLength(1);
    mouseUp();
    view.dispose();
    mouseDown(screen, 12, 22);
    mouseMove(55, 22);
    expect(handle.selects).toHaveLength(1);
    mouseUp();
  });

  it("copies a selection on Ctrl+C and stops the key", async () => {
    const { handle, host } = await setup();
    handle.selection = "picked   \n   \n";
    let forwarded = false;
    document.addEventListener("keydown", () => {
      forwarded = true;
    });
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
    expect(copied).toBe("picked");
    expect(forwarded).toBe(false);
  });

  it("copies on Cmd+C too, and forwards every other key", async () => {
    const { handle, host } = await setup();
    handle.selection = "picked";
    let forwarded = 0;
    document.addEventListener("keydown", () => {
      forwarded += 1;
    });
    // Shift stays the owner's copy chord: forwarded untouched.
    host.dispatchEvent(
      new KeyboardEvent("keydown", { key: "C", ctrlKey: true, shiftKey: true, bubbles: true }),
    );
    // No selection: the interrupt goes through as today.
    handle.selection = "";
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true }));
    // A plain key is never a copy.
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "x", ctrlKey: true, bubbles: true }));
    expect(copied).toBeNull();
    expect(forwarded).toBe(4);
    // Cmd+C with a selection copies.
    handle.selection = "picked";
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true }));
    expect(copied).toBe("picked");
    expect(forwarded).toBe(4);
  });
});
