// SPDX-License-Identifier: Apache-2.0
// The computer layout draws the terminal at its final size: no CSS
// transform anywhere, so the mouse maps unscaled cells and the selection
// is exact, and the layout never changes the grid the session draws at. The terminal also reaches
// the right and bottom edges of its area: the desktop sheet zeroes the
// phone card's padding, margin and frame around the panes, the pane,
// the fit and the scale.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownedSizeOf, refitDesktopLayout } from "../src/terminal-grid-fit.js";
import { TerminalView } from "../src/terminal.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";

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

describe("refitDesktopLayout", () => {
  it("leaves no transform and fills the panel", () => {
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
      refitDesktopLayout({
        fit, scaler, host, pane,
        fitWidth: 1000, naturalWidth: 800, naturalHeight: 384, rowHeight: 16,
        alternate: false,
      });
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

  it("accounts for scaler padding in refitDesktopLayout and ownedSizeOf", () => {
    const fit = document.createElement("div");
    const scaler = document.createElement("div");
    scaler.className = "term-scale";
    scaler.style.padding = "8px 0 0 8px";
    const host = document.createElement("div");
    const pane = document.createElement("div");
    document.body.appendChild(pane);
    pane.appendChild(fit);
    fit.appendChild(scaler);
    scaler.appendChild(host);
    try {
      Object.defineProperty(fit, "clientWidth", { value: 1008, configurable: true });
      Object.defineProperty(pane, "clientHeight", { value: 408, configurable: true });
      refitDesktopLayout({
        fit, scaler, host, pane,
        fitWidth: 1008, naturalWidth: 800, naturalHeight: 384, rowHeight: 16,
        alternate: false,
      });
      expect(host.style.width).toBe("1000px");
      expect(scaler.style.width).toBe("1008px");
      expect(scaler.style.height).toBe("392px");
      expect(pane.style.getPropertyValue("--term-visual-h")).toBe("392px");
      const size = ownedSizeOf({
        handle: new FakeHandle(80, 24),
        fit,
        pane,
        cols: 80,
        rows: 24,
        natural: { width: 800, height: 384 },
      });
      expect(size).toEqual({ cols: 100, rows: 25 });
    } finally {
      pane.remove();
    }
  });
});

/** The desktop media blocks of the computer-layout sheet, as text. */
function desktopCss(): string {
  const css = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "session-desktop.css"),
    "utf8",
  );
  const blocks: string[] = [];
  for (const part of css.split("@media")) {
    if (part.includes("(min-width: 1024px)") && part.includes("(pointer: fine)")) {
      blocks.push(part);
    }
  }
  return blocks.join("\n");
}

/** Every declaration block whose selector list names `selector`. */
function declarationsFor(desktop: string, selector: string): string[] {
  const found: string[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = rule.exec(desktop)) !== null) {
    const selectors = match[1] ?? "";
    if (selectors.split(",").some((candidate) => candidate.trim().endsWith(selector))) {
      found.push(match[2] ?? "");
    }
  }
  return found;
}

describe("the desktop sheet's terminal edges", () => {
  it("zeroes padding and margin around the panes, pane and fit", () => {
    const desktop = desktopCss();
    expect(desktop).not.toBe("");
    for (const selector of [".swipe-panes", ".term-pane", ".term-fit"]) {
      const declarations = declarationsFor(desktop, selector);
      expect(declarations.length, `${selector} must be styled on the desktop`).toBeGreaterThan(0);
      expect(
        declarations.some((body) => /padding\s*:\s*0/.test(body) && /margin\s*:\s*0/.test(body)),
        `${selector} must carry padding: 0 with margin: 0 on the desktop`,
      ).toBe(true);
    }
    // No desktop rule brings the phone card's inset back.
    expect(desktop).not.toMatch(/\.term-pane[^}]*padding\s*:\s*8px/);
  });

  it("frames nothing and stretches the scale full width", () => {
    const desktop = desktopCss();
    for (const selector of [".term-pane", ".term-fit", ".term-scale"]) {
      const declarations = declarationsFor(desktop, selector);
      expect(
        declarations.some((body) => /border\s*:\s*0/.test(body) && /border-radius\s*:\s*0/.test(body)),
        `${selector} must be frameless on the desktop`,
      ).toBe(true);
    }
    const scale = declarationsFor(desktop, ".term-scale");
    expect(scale.some((body) => /width\s*:\s*100%/.test(body))).toBe(true);
    expect(scale.some((body) => /padding\s*:\s*8px\s+0\s+0\s+8px/.test(body))).toBe(true);
  });

  it("flattens every panel file cell into single-column rows, mosaic included", () => {
    const desktop = desktopCss();
    // The panel never shows the mosaic grid: list or mosaic, every file
    // cell flattens with the graph rows and the upload rows.
    for (const selector of [".graph-row", ".shelf-item", ".shelf-cell", ".upload-item"]) {
      const declarations = declarationsFor(desktop, selector);
      expect(declarations.length, `${selector} must be styled on the desktop`).toBeGreaterThan(0);
      expect(
        declarations.some(
          (body) => /background\s*:\s*none/.test(body) && /border\s*:\s*0/.test(body),
        ),
        `${selector} must be flat on the desktop`,
      ).toBe(true);
    }
    const grid = declarationsFor(desktop, ".shelf-grid");
    expect(
      grid.some((body) => /grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/.test(body)),
      "the panel files grid must be a single column",
    ).toBe(true);
  });
});

describe("TerminalView on the computer layout", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("applies no transform and keeps the session's grid", () => {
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
    // The program draws at the PTY's columns: a layout never changes them.
    expect(view.size).toEqual({ cols: 80, rows: 24 });
    expect(handles[0]?.resizes).toEqual([]);
    // Neither the host nor its ancestors carry a transform.
    expect(host.style.transform).toBe("");
    expect(scaler.style.transform).toBe("");
    expect(fit.style.transform).toBe("");
    expect(fit.dataset.scale).toBe("1");
    view.dispose();
  });

  it("keeps a session wider than 120 columns at its own width", () => {
    stubDesktopLayout();
    const { parent, view, handles } = setupView();
    view.mount(parent, 210, 40);
    const { fit, host } = boxes(parent);
    Object.defineProperty(fit, "clientWidth", { value: 1000, configurable: true });
    Object.defineProperty(host, "scrollWidth", { value: 2100, configurable: true });
    Object.defineProperty(host, "scrollHeight", { value: 640, configurable: true });
    view.refit();
    expect(view.size).toEqual({ cols: 210, rows: 40 });
    expect(handles[0]?.resizes).toEqual([]);
    // Wider than the panel: the whole grid stays reachable by scrolling.
    expect(host.style.width).toBe("2100px");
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
