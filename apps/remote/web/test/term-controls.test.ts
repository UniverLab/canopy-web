// SPDX-License-Identifier: Apache-2.0
// The terminal controls' fullscreen button: rendered only where the
// browser can honour it, toggling through the Fullscreen API and
// following fullscreenchange (maximize when windowed, minimize while
// fullscreen). happy-dom ships no Fullscreen API, so every leg stubs it.
// The resize buttons: the size that fits this device's panel, sent and
// applied locally on mount and re-asserted (debounced) whenever the panel
// changes; a foreign resized frame is followed, never answered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { icon } from "../src/icons-dom.js";
import {
  DESKTOP_TOOL_IDS,
  SIZE_DEBOUNCE_MS,
  isPhoneLayout,
  latestHidden,
  moveControlsToBar,
  restoreControlsToBar,
  termControlsHtml,
  termLatestHtml,
  wireTermControls,
} from "../src/term-controls.js";
import type { TermControls, TermControlsDeps, TermControlsView } from "../src/term-controls.js";
import type { TermSize } from "../src/terminal.js";
import { RESIZE_STEP_COLS } from "../src/terminal-geometry.js";
import { SessionController } from "../src/session.js";
import {
  DESKTOP_FONT_MIN,
  readControlWidth,
  readDesktopFontSize,
  writeControlWidth,
} from "../src/terminal-prefs.js";

/** The icon markup as the DOM serializes it (paths gain close tags). */
function rendered(name: Parameters<typeof icon>[0]): string {
  const host = document.createElement("span");
  host.innerHTML = icon(name);
  return host.innerHTML;
}

function deps(root: HTMLElement): TermControlsDeps {
  return {
    root,
    sessionId: () => "s1",
    terminalView: () => null,
    onControlSize: () => {},
    onReleaseSize: () => {},
    onLocalSize: () => {},
    onBuilder: () => {},
    onCopy: () => {},
    onPaste: () => {},
  };
}

function stubMatchMedia(standalone: boolean): () => void {
  const real = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({
    matches: standalone && query === "(display-mode: standalone)",
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof globalThis.matchMedia;
  return () => {
    globalThis.matchMedia = real;
  };
}

function stubFullscreenEnabled(value: boolean): () => void {
  Object.defineProperty(document, "fullscreenEnabled", {
    value,
    configurable: true,
    writable: true,
  });
  return () => {
    delete (document as unknown as Record<string, unknown>)["fullscreenEnabled"];
  };
}

describe("term fullscreen button", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    document.body.innerHTML = "";
    localStorage.clear();
  });

  const mount = (): { root: HTMLDivElement } => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = termControlsHtml();
    wireTermControls(deps(root));
    return { root };
  };

  it("is absent when fullscreenEnabled is false", () => {
    cleanups.push(stubFullscreenEnabled(false), stubMatchMedia(false));
    const { root } = mount();
    expect(root.querySelector("#term-fullscreen")).toBeNull();
    // The rest of the row still renders.
    expect(root.querySelector("#term-zoom-in")).not.toBeNull();
    expect(root.querySelector("#term-builder")).not.toBeNull();
  });

  it("is absent in standalone display mode", () => {
    cleanups.push(stubFullscreenEnabled(true), stubMatchMedia(true));
    const { root } = mount();
    expect(root.querySelector("#term-fullscreen")).toBeNull();
  });

  it("places Paste beside Copy with clipboardPaste icon and wires onPaste", () => {
    cleanups.push(stubFullscreenEnabled(true), stubMatchMedia(false));
    const root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = termControlsHtml();
    const onPaste = vi.fn();
    wireTermControls({ ...deps(root), onPaste });

    const copy = root.querySelector<HTMLButtonElement>("#term-copy");
    const paste = root.querySelector<HTMLButtonElement>("#term-paste");
    expect(copy).not.toBeNull();
    expect(paste).not.toBeNull();
    // Dictate sits between Copy and Paste (hidden here: no dictation allowed).
    expect(copy?.nextElementSibling?.id).toBe("term-dictate");
    expect(copy?.nextElementSibling?.nextElementSibling).toBe(paste);
    expect(paste?.getAttribute("aria-label")).toBe("Paste text");
    expect(paste?.getAttribute("title")).toBe("Paste text (Ctrl+V)");
    expect(paste?.querySelector("svg")?.outerHTML).toBe(rendered("clipboardPaste"));

    paste?.click();
    expect(onPaste).toHaveBeenCalledTimes(1);
  });

  it("gives Quick prompts a distinct writing icon and names every tool", () => {
    cleanups.push(stubFullscreenEnabled(true), stubMatchMedia(false));
    const { root } = mount();

    const quickSvg = root.querySelector("#term-quickinput svg")?.outerHTML;
    expect(quickSvg).toBe(rendered("pencilRuler"));
    expect(quickSvg).not.toBe(rendered("cornerDownLeft"));
    expect(quickSvg).not.toBe(rendered("keyboard"));

    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".term-controls button")];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.getAttribute("aria-label"), button.id).toBeTruthy();
      expect(button.getAttribute("title"), button.id).toBeTruthy();
    }
  });

  it("toggles through the stubbed API and follows fullscreenchange", () => {
    cleanups.push(stubFullscreenEnabled(true), stubMatchMedia(false));
    let current: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", {
      get: () => current,
      configurable: true,
    });
    cleanups.push(() => {
      delete (document as unknown as Record<string, unknown>)["fullscreenElement"];
    });
    const requestFullscreen = vi.fn((): Promise<void> => {
      current = document.documentElement;
      return Promise.resolve();
    });
    const exitFullscreen = vi.fn((): Promise<void> => {
      current = null;
      return Promise.resolve();
    });
    Object.defineProperty(document.documentElement, "requestFullscreen", {
      value: requestFullscreen,
      configurable: true,
      writable: true,
    });
    cleanups.push(() => {
      delete (document.documentElement as unknown as Record<string, unknown>)[
        "requestFullscreen"
      ];
    });
    Object.defineProperty(document, "exitFullscreen", {
      value: exitFullscreen,
      configurable: true,
      writable: true,
    });
    cleanups.push(() => {
      delete (document as unknown as Record<string, unknown>)["exitFullscreen"];
    });

    const { root } = mount();
    const button = root.querySelector<HTMLButtonElement>("#term-fullscreen");
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-pressed")).toBe("false");
    expect(button?.getAttribute("aria-label")).toBe("Enter fullscreen");
    expect(button?.innerHTML).toBe(rendered("maximize"));

    button?.click();
    expect(requestFullscreen).toHaveBeenCalledWith({ navigationUI: "hide" });
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(button?.getAttribute("aria-pressed")).toBe("true");
    expect(button?.getAttribute("aria-label")).toBe("Exit fullscreen");
    expect(button?.innerHTML).toBe(rendered("minimize"));

    button?.click();
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(button?.getAttribute("aria-pressed")).toBe("false");
    expect(button?.getAttribute("aria-label")).toBe("Enter fullscreen");
    expect(button?.innerHTML).toBe(rendered("maximize"));
  });
});

/** The view slice the size controls drive, with a panel size the test sets. */
class StubView implements TermControlsView {
  fitted = true;
  isAlternate = false;
  fits: TermSize | null;
  /** Every cols the controls asked rows for, in order. */
  rowQueries: number[] = [];
  rowsForValue: number | null | undefined;
  private release: () => void = () => {};
  private readonly readyPromise: Promise<void>;

  constructor(fits: TermSize | null, open = true) {
    this.fits = fits;
    this.fitted = open;
    this.readyPromise = open
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          this.release = resolve;
        });
  }

  fonts: number[] = [];

  scrollToLatest = (): void => {};
  setFontSize = (px: number): void => {
    this.fonts.push(px);
  };
  ready = (): Promise<void> => this.readyPromise;
  ownedSize = (): TermSize | null => this.fits;
  rowsFor = (cols: number): number | null => {
    this.rowQueries.push(cols);
    return this.rowsForValue !== undefined ? this.rowsForValue : (this.fits?.rows ?? null);
  };

  open(): void {
    this.fitted = true;
    this.release();
  }
}

describe("owned size", () => {
  let root: HTMLDivElement;
  let view: StubView | null;
  let sent: TermSize[];
  let local: TermSize[];
  let released: number;
  let controls: TermControls;

  const zoomIn = (): HTMLButtonElement => {
    const el = root.querySelector<HTMLButtonElement>("#term-zoom-in");
    if (!el) {
      throw new Error("missing #term-zoom-in");
    }
    return el;
  };

  const zoomOut = (): HTMLButtonElement => {
    const el = root.querySelector<HTMLButtonElement>("#term-zoom-out");
    if (!el) {
      throw new Error("missing #term-zoom-out");
    }
    return el;
  };

  const mount = (sessionId = "s1"): void => {
    root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = `<div id="term-pane"></div>${termControlsHtml()}`;
    controls = wireTermControls({
      ...deps(root),
      sessionId: () => sessionId,
      terminalView: () => view,
      onControlSize: (cols, rows) => sent.push({ cols, rows }),
      onReleaseSize: () => {
        released += 1;
      },
      onLocalSize: (cols, rows) => local.push({ cols, rows }),
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // A phone: a narrow-or-touch layout, which happy-dom is not (1024 px
    // with a fine pointer), so every test but the wide ones stubs it.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    view = new StubView({ cols: 44, rows: 19 });
    sent = [];
    local = [];
    released = 0;
    mount();
  });

  afterEach(() => {
    controls.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    localStorage.clear();
  });

  it("renders no size row, just the controls", () => {
    // No switch, no note, no Fit button, no slider: the width lives in
    // the +/− buttons now.
    expect(root.querySelector("#term-control-size")).toBeNull();
    expect(root.querySelector(".term-size")).toBeNull();
    expect(root.querySelector(".term-size-toggle")).toBeNull();
    expect(root.querySelector(".term-size-note")).toBeNull();
    expect(root.querySelector("#term-size-fit")).toBeNull();
    expect(root.querySelector("#term-size-scale")).toBeNull();
    expect(root.querySelector("#term-size-value")).toBeNull();
    expect(root.querySelector("#term-zoom-in")).not.toBeNull();
    expect(root.querySelector("#term-zoom-out")).not.toBeNull();
  });

  it("asserts the fitted cols on a wide screen and steps inside the fitted range", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: fine)",
    }));
    controls.dispose();
    document.body.innerHTML = "";
    view = new StubView({ cols: 200, rows: 40 });
    mount();
    // The fitted cols go out at once, past the phone's own maximum.
    controls.reassert();
    expect(sent).toEqual([{ cols: 200, rows: 40 }]);
    expect(local).toEqual([{ cols: 200, rows: 40 }]);
    expect(zoomOut().disabled).toBe(true);
    expect(zoomIn().disabled).toBe(false);
    // A press inside the fitted range asserts and remembers it: + narrows
    // (bigger text), − widens (smaller text).
    zoomIn().click();
    expect(sent.at(-1)).toEqual({ cols: 190, rows: 40 });
    expect(readControlWidth("s1", 200)).toBe(190);
    expect(zoomOut().disabled).toBe(false);
    expect(zoomIn().disabled).toBe(false);
    zoomOut().click();
    expect(sent.at(-1)).toEqual({ cols: 200, rows: 40 });
    expect(zoomOut().disabled).toBe(true);
    // The phone range still clamps the same stop: the remembered width is
    // per layout, not per device.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    controls.reassert();
    expect(sent.at(-1)).toEqual({ cols: 120, rows: 40 });
  });

  it("asserts the phone width with the fitted rows on mount", () => {
    controls.reassert();
    // The panel's own size, never the host's: the local terminal takes it
    // too, so it fills the panel at the fitted scale.
    expect(sent).toEqual([{ cols: 60, rows: 19 }]);
    expect(local).toEqual([{ cols: 60, rows: 19 }]);
    // A remount (reconnect) may face a host at any size: send it again.
    controls.reassert();
    expect(sent).toEqual([
      { cols: 60, rows: 19 },
      { cols: 60, rows: 19 },
    ]);
  });

  it("re-sends once, debounced, while the panel keeps changing", () => {
    controls.reassert();
    view!.fits = { cols: 90, rows: 30 };
    globalThis.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS - 50);
    globalThis.dispatchEvent(new Event("orientationchange"));
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS - 1);
    expect(sent).toHaveLength(1);
    document.dispatchEvent(new Event("fullscreenchange"));
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    // The phone width stays; the rows follow the taller panel.
    expect(sent).toEqual([
      { cols: 60, rows: 19 },
      { cols: 60, rows: 30 },
    ]);
    expect(local).toEqual(sent);
    // A later panel change reaches the same debounce through the shell.
    view!.fits = { cols: 72, rows: 24 };
    controls.schedule();
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    expect(sent.at(-1)).toEqual({ cols: 60, rows: 24 });
  });

  it("never re-sends a size that did not change", () => {
    controls.reassert();
    globalThis.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    controls.schedule();
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    expect(sent).toHaveLength(1);
    // A tap, key or button press with nothing changed sends nothing either.
    controls.assertNow();
    expect(sent).toHaveLength(1);
  });

  it("waits for a terminal behind the font gate before measuring", async () => {
    const gated = new StubView({ cols: 50, rows: 20 }, false);
    view = gated;
    controls.reassert();
    expect(sent).toEqual([]);
    gated.open();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([{ cols: 60, rows: 20 }]);
  });

  it("retries a panel that is not measured yet", () => {
    view!.fits = null;
    controls.reassert();
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    view!.fits = { cols: 60, rows: 22 };
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    expect(sent).toEqual([{ cols: 60, rows: 22 }]);
  });

  it("asserts nothing without a terminal, until the mount re-asserts", () => {
    view = null;
    controls.reassert();
    expect(sent).toEqual([]);
    view = new StubView({ cols: 44, rows: 19 });
    controls.reassert();
    expect(sent).toEqual([{ cols: 60, rows: 19 }]);
  });

  it("releases on dispose after asserting, then stops watching", () => {
    controls.reassert();
    // A press asserts at once: no debounce to wait out.
    zoomOut().click();
    zoomOut().click();
    expect(sent).toEqual([
      { cols: 60, rows: 19 },
      { cols: 70, rows: 19 },
      { cols: 80, rows: 19 },
    ]);
    controls.dispose();
    // Leaving after asserting releases the size; nothing else goes out.
    expect(sent).toHaveLength(3);
    expect(released).toBe(1);
    view!.fits = { cols: 90, rows: 30 };
    globalThis.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS * 2);
    expect(sent).toHaveLength(3);
    expect(released).toBe(1);
  });

  it("sends nothing on dispose without an assert", () => {
    controls.dispose();
    expect(sent).toEqual([]);
    expect(released).toBe(0);
  });

  it("follows a foreign resized frame in place without answering", () => {
    controls.handleResized(120, 40);
    // Followed in place, nothing sent back.
    expect(local).toEqual([{ cols: 120, rows: 40 }]);
    expect(sent).toEqual([]);
    expect(released).toBe(0);
    // The next tap, key or button press takes this device's size back.
    controls.assertNow();
    expect(sent).toEqual([{ cols: 60, rows: 19 }]);
    expect(local).toEqual([
      { cols: 120, rows: 40 },
      { cols: 60, rows: 19 },
    ]);
  });

  it("ignores the echo of this device's own size", () => {
    controls.reassert();
    controls.handleResized(60, 19);
    expect(local).toEqual([{ cols: 60, rows: 19 }]);
    expect(sent).toHaveLength(1);
    // Nothing to take back: the next tap sends nothing new.
    controls.assertNow();
    expect(sent).toHaveLength(1);
  });

  it("never mistakes a slow echo of an older size for a foreign one", () => {
    controls.reassert();
    view!.fits = { cols: 90, rows: 30 };
    globalThis.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    expect(sent).toHaveLength(2);
    // The host answers both, the older one first.
    controls.handleResized(60, 19);
    controls.handleResized(60, 30);
    expect(local).toHaveLength(2);
    expect(sent).toHaveLength(2);
  });

  it("follows a resize that lands before its own first assert", async () => {
    const gated = new StubView({ cols: 50, rows: 20 }, false);
    view = gated;
    controls.reassert();
    controls.handleResized(120, 40);
    expect(local).toEqual([{ cols: 120, rows: 40 }]);
    expect(sent).toEqual([]);
    // The mount still asserts once the terminal opens.
    gated.open();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([{ cols: 60, rows: 20 }]);
  });

  it("starts_a_remembered_mount_at_the_stored_width", () => {
    controls.dispose();
    document.body.innerHTML = "";
    writeControlWidth("s1", 75);
    mount("s1");
    controls.reassert();
    expect(sent).toEqual([{ cols: 75, rows: 19 }]);
    // Inside the range both buttons still work.
    expect(zoomIn().disabled).toBe(false);
    expect(zoomOut().disabled).toBe(false);
  });

  it("zooms the text on the computer layout and lets the grid follow", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query !== "(max-width: 639px)",
    }));
    controls.dispose();
    document.body.innerHTML = "";
    // A width remembered before never narrows the computer's grid.
    writeControlWidth("s1", 60);
    const wide = new StubView({ cols: 210, rows: 50 });
    view = wide;
    mount();
    controls.reassert();
    expect(sent).toEqual([{ cols: 210, rows: 50 }]);
    const before = readDesktopFontSize();
    expect(before).toBeNull();
    zoomIn().click();
    const px = readDesktopFontSize();
    expect(wide.fonts).toEqual([px]);
    // Bigger glyphs fit fewer cells: the settled measure goes to the host.
    wide.fits = { cols: 190, rows: 46 };
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    expect(sent.at(-1)).toEqual({ cols: 190, rows: 46 });
    expect(local.at(-1)).toEqual({ cols: 190, rows: 46 });
    zoomOut().click();
    expect(readDesktopFontSize()).toBe((px ?? 0) - 1);
    // Each end of the range spends its button.
    for (let i = 0; i < 30; i += 1) {
      zoomOut().click();
    }
    vi.advanceTimersByTime(SIZE_DEBOUNCE_MS);
    controls.reassert();
    expect(readDesktopFontSize()).toBe(DESKTOP_FONT_MIN);
    expect(zoomOut().disabled).toBe(true);
    expect(zoomIn().disabled).toBe(false);
  });

  it("is_phone_layout_on_narrow_or_coarse_screens_only", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    expect(isPhoneLayout()).toBe(true);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 639px)",
    }));
    expect(isPhoneLayout()).toBe(true);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: fine)",
    }));
    expect(isPhoneLayout()).toBe(false);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(isPhoneLayout()).toBe(true);
  });

  it("disables the spent button at each end of the range", () => {
    // Fresh storage: the phone default (60), both buttons have room.
    controls.reassert();
    expect(sent).toEqual([{ cols: 60, rows: 19 }]);
    expect(zoomIn().disabled).toBe(false);
    expect(zoomOut().disabled).toBe(false);
    // Walk to the widest width: − is spent there instead.
    for (let i = 0; i < 10; i += 1) {
      zoomOut().click();
    }
    expect(sent.at(-1)).toEqual({ cols: 120, rows: 19 });
    expect(readControlWidth("s1")).toBe(120);
    expect(zoomOut().disabled).toBe(true);
    expect(zoomIn().disabled).toBe(false);
    // A press at the clamp is quiet: nothing goes out, nothing remembered.
    const frames = sent.length;
    zoomOut().click();
    expect(sent).toHaveLength(frames);
    expect(readControlWidth("s1")).toBe(120);
  });

  it("remembers_the_width_per_session", () => {
    controls.reassert();
    zoomOut().click();
    zoomOut().click();
    expect(readControlWidth("s1")).toBe(80);
    expect(sent.at(-1)).toEqual({ cols: 80, rows: 19 });
    controls.dispose();
    expect(released).toBe(1);
    document.body.innerHTML = "";
    mount("s2");
    // Another session starts at the phone default with its own width.
    expect(readControlWidth("s2")).toBeNull();
    controls.reassert();
    expect(sent.at(-1)).toEqual({ cols: 60, rows: 19 });
    // The first session kept its own width.
    expect(readControlWidth("s1")).toBe(80);
  });

  it("starts a phone with nothing remembered at 60 columns", () => {
    expect(readControlWidth("s1")).toBeNull();
    controls.reassert();
    expect(sent).toEqual([{ cols: 60, rows: 19 }]);
  });

  it("keeps a remembered width over the phone default", () => {
    controls.dispose();
    document.body.innerHTML = "";
    // A remembered width (on the 5-column step) wins over the phone default.
    writeControlWidth("s1", 50);
    mount("s1");
    controls.reassert();
    expect(sent).toEqual([{ cols: 50, rows: 19 }]);
  });

  it("reaches the 40-column floor from 60 in two taps and no further", () => {
    controls.reassert();
    // − is "smaller text" (widens the PTY); + is "bigger text" (narrows it).
    zoomIn().click();
    expect(sent.at(-1)).toEqual({ cols: 50, rows: 19 });
    zoomIn().click();
    expect(sent.at(-1)).toEqual({ cols: 40, rows: 19 });
    expect(zoomIn().disabled).toBe(true);
    // A third press at the floor is quiet: nothing goes out.
    const frames = sent.length;
    zoomIn().click();
    expect(sent).toHaveLength(frames);
    expect(readControlWidth("s1")).toBe(40);
  });

  it("keeps the same +/− ids, named for the text they show", () => {
    expect(root.querySelector("#term-zoom-out")?.getAttribute("aria-label")).toBe(
      "Show smaller text",
    );
    expect(root.querySelector("#term-zoom-in")?.getAttribute("aria-label")).toBe(
      "Show larger text",
    );
  });

  it("steps the PTY width with the +/− buttons and sends resize frames", () => {
    controls.reassert();
    // Fresh storage: the phone default (60 columns) goes out on open.
    expect(sent).toEqual([{ cols: 60, rows: 19 }]);
    // − widens the PTY by a step (smaller text): a resize frame goes out
    // at once.
    zoomOut().click();
    expect(sent).toEqual([
      { cols: 60, rows: 19 },
      { cols: 60 + RESIZE_STEP_COLS, rows: 19 },
    ]);
    expect(local.at(-1)).toEqual({ cols: 70, rows: 19 });
    expect(readControlWidth("s1")).toBe(70);
    // Rows come from rowsFor at the new width, not the old grid.
    expect(view!.rowQueries.at(-1)).toBe(70);
    // …and − widens again, then + narrows it back (bigger text).
    zoomOut().click();
    expect(sent.at(-1)).toEqual({ cols: 80, rows: 19 });
    zoomIn().click();
    expect(sent.at(-1)).toEqual({ cols: 70, rows: 19 });
    expect(readControlWidth("s1")).toBe(70);
  });

  it("takes the rows from rowsFor at the stepped width", () => {
    view!.rowsForValue = 25;
    controls.reassert();
    expect(sent).toEqual([{ cols: 60, rows: 25 }]);
    zoomOut().click();
    expect(sent.at(-1)).toEqual({ cols: 70, rows: 25 });
    expect(view!.rowQueries).toEqual([60, 70]);
  });

  it("clamps the stepped width to the owned bounds and stays quiet there", () => {
    writeControlWidth("s1", 120);
    controls.reassert();
    expect(sent).toEqual([{ cols: 120, rows: 19 }]);
    // Past the maximum the press changes nothing: no frame goes out, and
    // − shows as disabled.
    expect(zoomOut().disabled).toBe(true);
    zoomOut().click();
    expect(sent).toEqual([{ cols: 120, rows: 19 }]);
    // A press back inside the range narrows again (bigger text): the
    // disabled − stays quiet, so + does the stepping.
    zoomIn().click();
    expect(sent.at(-1)).toEqual({ cols: 110, rows: 19 });
    expect(readControlWidth("s1")).toBe(110);
    expect(sent).toHaveLength(2);
    // A press after a foreign size still takes the size back.
    controls.handleResized(100, 30);
    expect(local.at(-1)).toEqual({ cols: 100, rows: 30 });
    zoomIn().click();
    expect(sent.at(-1)).toEqual({ cols: 100, rows: 19 });
    expect(local.at(-1)).toEqual({ cols: 100, rows: 19 });
  });

  it("repaints from the fresh snapshot after a resize with no duplicated output", () => {
    const writes: Uint8Array[] = [];
    let clears = 0;
    const controller = new SessionController({
      send: () => true,
      terminal: () => ({
        write: (data: Uint8Array) => {
          writes.push(data);
        },
        clear: () => {
          clears += 1;
        },
      }),
    });
    const text = (value: string): Uint8Array => new TextEncoder().encode(value);
    controller.open("s1");
    controller.handleSnapshot({ id: "s1", cols: 40, rows: 19, seq: 7, data: text("hello") });
    expect(clears).toBe(1);
    expect(writes).toEqual([text("hello")]);
    // A resize repaints from the host's fresh snapshot: the terminal is
    // cleared and only output newer than the snapshot's seq applies, once.
    controller.handleOut({ id: "s1", seq: 7, data: text("STALE") });
    controller.handleOut({ id: "s1", seq: 8, data: text("!") });
    controller.handleOut({ id: "s1", seq: 9, data: text("?") });
    controller.handleSnapshot({ id: "s1", cols: 50, rows: 19, seq: 9, data: text("hello!?") });
    expect(clears).toBe(2);
    expect(writes).toEqual([text("hello"), text("!"), text("?"), text("hello!?")]);
    // A frame at the new floor never replays.
    controller.handleOut({ id: "s1", seq: 9, data: text("STALE") });
    expect(writes).toHaveLength(4);
  });
});

describe("the latest button", () => {
  it("renders outside the toolbar, icon-only and named", () => {
    const root = document.createElement("div");
    root.innerHTML = termControlsHtml();
    expect(root.querySelector("#term-latest")).toBeNull();
    root.innerHTML = termLatestHtml();
    const latest = root.querySelector<HTMLButtonElement>("#term-latest");
    expect(latest?.hidden).toBe(true);
    expect(latest?.getAttribute("aria-label")).toBe("Scroll to the latest output");
    expect(latest?.getAttribute("title")).toBe("Scroll to the latest output");
    expect(latest?.textContent?.trim()).toBe("");
  });

  it("shows on the shell while not following, in fullscreen while scrolled down", () => {
    expect(latestHidden(true, false, 0)).toBe(true);
    expect(latestHidden(false, false, 0)).toBe(false);
    expect(latestHidden(false, false, 300)).toBe(false);
    // Alternate: shown only while steps up are pending (the count, not the pane).
    expect(latestHidden(false, true, 0)).toBe(true);
    expect(latestHidden(false, true, 1)).toBe(false);
    expect(latestHidden(true, true, 3)).toBe(false);
  });
});

describe("desktop topbar tools", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    document.body.innerHTML = "";
    localStorage.clear();
  });

  it("carries the upload paperclip between Builder and Copy and restores it", () => {
    cleanups.push(stubFullscreenEnabled(false), stubMatchMedia(false));
    const root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = termControlsHtml();
    // The upload view's paperclip, created beside the row after the fact.
    const attach = document.createElement("button");
    attach.type = "button";
    attach.id = "term-attach";
    root.querySelector("#term-builder")?.insertAdjacentElement("afterend", attach);
    const host = document.createElement("div");
    host.className = "desktop-tools";
    root.append(host);
    expect(DESKTOP_TOOL_IDS).toContain("term-attach");
    expect(moveControlsToBar(root, host)).toBe(true);
    const order = [...host.querySelectorAll("button")].map((button) => button.id);
    expect(order.indexOf("term-attach")).toBeGreaterThan(order.indexOf("term-builder"));
    expect(order.indexOf("term-attach")).toBeLessThan(order.indexOf("term-copy"));
    restoreControlsToBar(root);
    expect(root.querySelector(".term-controls #term-attach")).not.toBeNull();
  });

  it("names the copy and paste shortcuts on hover", () => {
    cleanups.push(stubFullscreenEnabled(false), stubMatchMedia(false));
    const root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = termControlsHtml();
    expect(root.querySelector("#term-copy")?.getAttribute("title")).toContain("Ctrl+Shift+C");
    expect(root.querySelector("#term-paste")?.getAttribute("title")).toContain("Ctrl+V");
  });
});
