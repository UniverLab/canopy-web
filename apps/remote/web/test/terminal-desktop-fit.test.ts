// SPDX-License-Identifier: Apache-2.0
// The computer layout draws the terminal at its final size: no CSS
// transform anywhere, and the grid fits by columns so the mouse maps
// unscaled cells and the selection is exact.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  desktopColsForWidth,
  refitDesktopLayout,
} from "../src/terminal-grid-fit.js";
import { TerminalView } from "../src/terminal.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";
import { OWNED_MAX_COLS, OWNED_MIN_COLS } from "../src/terminal-geometry.js";

const DESKTOP_QUERY = "(min-width: 1024px) and (pointer: fine)";

function stubDesktopLayout(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === DESKTOP_QUERY,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

class FakeHandle implements TerminalHandle {
  resizes: { cols: number; rows: number }[] = [];
  cols: number;
  rows: number;
  alternate = false;
  atBottom = true;
  scrolledToBottom = 0;
  written: Uint8Array[] = [];

  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
  }

  write = (data: Uint8Array): void => {
    this.written.push(data);
  };
  clear = (): void => {};
  focus = (): void => {};
  blur = (): void => {};
  scrollToBottom = (): void => {
    this.scrolledToBottom += 1;
  };
  isAtBottom = (): boolean => this.atBottom;
  onUserInput = (): (() => void) => () => {};
  onScroll = (): (() => void) => () => {};
  onReady = (callback: () => void): (() => void) => {
    callback();
    return () => {};
  };
  getSelection = (): string => "";
  onSelectionChange = (): (() => void) => () => {};
  bufferText = (): string => "";
  resize = (cols: number, rows: number): void => {
    this.cols = cols;
    this.rows = rows;
    this.resizes.push({ cols, rows });
  };
  dispose = (): void => {};
}

function setupView() {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const handles: FakeHandle[] = [];
  const factory: TerminalFactory = (_host, cols, rows) => {
    const handle = new FakeHandle(cols, rows);
    handles.push(handle);
    return handle;
  };
  const view = new TerminalView(factory, { onUserInput: () => {} });
  return { parent, view, handles };
}

function boxes(parent: HTMLElement) {
  const fit = parent.querySelector<HTMLElement>(".term-fit");
  const scaler = parent.querySelector<HTMLElement>(".term-scale");
  const host = parent.querySelector<HTMLElement>(".term-host");
  if (!fit || !scaler || !host) {
    throw new Error("missing scaffold");
  }
  return { fit, scaler, host };
}

describe("desktopColsForWidth", () => {
  it("fits columns to the available width", () => {
    // 1000 px at a 10 px cell: 100 columns.
    expect(desktopColsForWidth(1000, 10, 80)).toBe(100);
  });

  it("clamps to the owned column bounds", () => {
    expect(desktopColsForWidth(10, 10, 80)).toBe(OWNED_MIN_COLS);
    expect(desktopColsForWidth(100_000, 10, 80)).toBe(OWNED_MAX_COLS);
    expect(OWNED_MIN_COLS).toBe(40);
    expect(OWNED_MAX_COLS).toBe(120);
  });

  it("keeps the current count while unmeasured", () => {
    expect(desktopColsForWidth(0, 10, 80)).toBe(80);
    expect(desktopColsForWidth(1000, 0, 80)).toBe(80);
    expect(desktopColsForWidth(1000, 10, 0)).toBe(0);
  });
});

describe("refitDesktopLayout", () => {
  it("leaves no transform and resizes by columns", () => {
    const fit = document.createElement("div");
    const scaler = document.createElement("div");
    const host = document.createElement("div");
    const pane = document.createElement("div");
    document.body.appendChild(pane);
    pane.appendChild(fit);
    fit.appendChild(scaler);
    scaler.appendChild(host);
    try {
      host.style.transform = "scale(0.5)";
      scaler.style.transform = "scale(0.5)";
      const resizes: { cols: number; rows: number }[] = [];
      const cols = refitDesktopLayout({
        fit, scaler, host, pane,
        fitWidth: 1000, naturalWidth: 800, naturalHeight: 384, rowHeight: 16,
        cols: 80, rows: 24, alternate: false,
        resize: (nextCols, nextRows) => resizes.push({ cols: nextCols, rows: nextRows }),
      });
      expect(cols).toBe(100);
      expect(resizes).toEqual([{ cols: 100, rows: 24 }]);
      expect(host.style.transform).toBe("");
      expect(scaler.style.transform).toBe("");
      expect(fit.style.transform).toBe("");
      expect(host.style.width).toBe("1000px");
      expect(scaler.style.width).toBe("1000px");
      expect(fit.dataset.scale).toBe("1");
      expect(pane.scrollLeft).toBe(0);
    } finally {
      pane.remove();
    }
  });
});

describe("TerminalView on the computer layout", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("applies no transform and fits by columns", () => {
    stubDesktopLayout();
    const { parent, view, handles } = setupView();
    view.mount(parent, 80, 24);
    const { fit, scaler, host } = boxes(parent);
    // happy-dom has no layout: a 1000 px fit with 80 columns at a 10 px
    // cell and 24 rows at 16 px.
    Object.defineProperty(fit, "clientWidth", { value: 1000, configurable: true });
    Object.defineProperty(host, "scrollWidth", { value: 800, configurable: true });
    Object.defineProperty(host, "scrollHeight", { value: 384, configurable: true });
    view.refit();
    // The grid fits the width by columns (1000 / 10), never by scale.
    expect(view.size).toEqual({ cols: 100, rows: 24 });
    expect(handles[0]?.resizes).toEqual([{ cols: 100, rows: 24 }]);
    // Neither the host nor its ancestors carry a transform.
    expect(host.style.transform).toBe("");
    expect(scaler.style.transform).toBe("");
    expect(fit.style.transform).toBe("");
    expect(fit.dataset.scale).toBe("1");
    view.dispose();
  });

  it("keeps the host sized to the layout width", () => {
    stubDesktopLayout();
    const { parent, view } = setupView();
    view.mount(parent, 80, 24);
    const { fit, host } = boxes(parent);
    Object.defineProperty(fit, "clientWidth", { value: 1000, configurable: true });
    Object.defineProperty(host, "scrollWidth", { value: 800, configurable: true });
    Object.defineProperty(host, "scrollHeight", { value: 384, configurable: true });
    view.refit();
    expect(host.style.width).toBe("1000px");
    view.dispose();
  });
});
