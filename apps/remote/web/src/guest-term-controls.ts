// SPDX-License-Identifier: Apache-2.0
// The guest session's terminal controls: the owner's control row — smaller
// text, larger text, Keys, Builder, Copy, Paste and Fullscreen — plus the
// floating button to the latest output. The markup stays one source with
// the owner (guestControlsHtml is the owner's row plus the owner's float,
// so icons, order, labels, the 44 px targets and the 360 px fit cannot
// fork); only the wiring differs, because a guest never owns the size: the
// zoom buttons change the guest's own font size (8 to 28 px, remembered
// per browser) and never send columns and rows.

import { Builder } from "./builder.js";
import type { CatalogStore } from "./catalog.js";
import { icon } from "./icons-dom.js";
import {
  confirmPasteLines,
  insertPaste,
  openPasteBox,
  readClipboardText,
} from "./paste-text.js";
import { latestHidden, termControlsHtml, termLatestHtml } from "./term-controls.js";
import {
  GUEST_FONT_DEFAULT,
  GUEST_FONT_MAX,
  GUEST_FONT_MIN,
  fitGuestFontSize,
  isDesktopLayout,
  pointerIsFine,
  readDesktopKeyBarVisible,
  readGuestFontSize,
  readKeyBarVisible,
  writeDesktopKeyBarVisible,
  writeGuestFontSize,
  writeKeyBarVisible,
} from "./terminal-prefs.js";
import { TermCopySheet, wireCopyFloat } from "./term-copy.js";
import type { TerminalView } from "./terminal.js";

/** The guest's control row: the owner's row, so the two cannot fork. */
export function guestControlsRowHtml(): string {
  return termControlsHtml();
}

/** The guest's latest button: the owner's float, so the two cannot fork. */
export function guestLatestHtml(): string {
  return termLatestHtml();
}

/**
 * The combined guest markup: the owner's row plus the owner's float. The
 * no-fork contract — a test fails when this stops matching the owner's
 * own markup.
 */
export function guestControlsHtml(): string {
  return `${guestControlsRowHtml()}${guestLatestHtml()}`;
}

export interface GuestTermControlsDeps {
  /** The open terminal, if the snapshot has mounted one. */
  terminalView: () => TerminalView | null;
  /** True while the hub holds this guest read-only. */
  isReadOnly: () => boolean;
  /** The host catalog the guest Builder reads its mic gate from. */
  catalog: CatalogStore;
  /** Typed text for the open session; false when nothing went out. */
  sendText: (text: string) => boolean;
  /** One cell's width at a size; the canvas measure below is the default. */
  measureCell?: (px: number) => number;
}

export interface GuestTermControls {
  /** The latest button, for the view to reveal as follow changes. */
  latestButton: HTMLButtonElement | null;
  /** A terminal (re)mounted: fit or re-apply the size, rewire the float. */
  terminalMounted: () => void;
  /** Recompute the latest button from the terminal's follow state. */
  syncLatest: () => void;
  /** The permission changed: Keys, Builder and Paste hide or return at once. */
  setReadOnly: (readOnly: boolean) => void;
  /** The session view is going away: close the sheets, drop the listeners. */
  dispose: () => void;
}

/** One cell's width at a size off a canvas: no layout, no host fetch. */
export function measureGuestCell(px: number): number {
  const fallback = px * 0.6;
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return fallback;
    }
    ctx.font = `${px}px "JetBrains Mono", ui-monospace, monospace`;
    const width = ctx.measureText("MMMMMMMMMM").width / 10;
    return width > 0 ? width : fallback;
  } catch {
    return fallback;
  }
}

export function wireGuestTermControls(
  root: HTMLElement,
  deps: GuestTermControlsDeps,
): GuestTermControls {
  const measure = deps.measureCell ?? measureGuestCell;
  let size: number | null = readGuestFontSize();
  const termCopy = new TermCopySheet();
  const builder = new Builder(
    deps.catalog,
    {
      onCompose: () => false,
      onSend: () => false,
      onSendTyped: (text) => deps.sendText(text),
      onSchedule: () => false,
      onScheduledList: () => false,
      onScheduledCancel: () => false,
    },
    null,
    { guest: true },
  );
  let copyFloatDispose: (() => void) | null = null;
  let fullscreenDispose: (() => void) | null = null;
  let paneScrollDispose: (() => void) | null = null;
  let fitObserver: ResizeObserver | null = null;

  const currentSize = (): number => size ?? GUEST_FONT_DEFAULT;

  const zoomIn = root.querySelector<HTMLButtonElement>("#term-zoom-in");
  const zoomOut = root.querySelector<HTMLButtonElement>("#term-zoom-out");
  const keysButton = root.querySelector<HTMLButtonElement>("#term-keys");
  const keyBar = root.querySelector<HTMLElement>("#keybar");

  // A button that can do nothing more shows as disabled: + at the largest
  // size (the text cannot get bigger), − at the smallest.
  const paintZoomLimits = (): void => {
    const current = currentSize();
    if (zoomIn) {
      zoomIn.disabled = current >= GUEST_FONT_MAX;
    }
    if (zoomOut) {
      zoomOut.disabled = current <= GUEST_FONT_MIN;
    }
  };

  const stepFont = (delta: number): void => {
    const next = Math.min(GUEST_FONT_MAX, Math.max(GUEST_FONT_MIN, currentSize() + delta));
    size = next;
    writeGuestFontSize(next);
    deps.terminalView()?.setFontSize(next);
    paintZoomLimits();
  };
  zoomIn?.addEventListener("click", () => stepFont(1));
  zoomOut?.addEventListener("click", () => stepFont(-1));

  // The Keys switch hides the key bar and nothing else: the zoom buttons,
  // the builder and copy stay put. The computer layout remembers its own
  // choice apart from the phone's, starting hidden. The choice is
  // remembered per browser.
  const desktopKeyBar = isDesktopLayout();
  const readKeyBar = desktopKeyBar ? readDesktopKeyBarVisible : readKeyBarVisible;
  const writeKeyBar = desktopKeyBar ? writeDesktopKeyBarVisible : writeKeyBarVisible;
  const showKeyBar = (visible: boolean): void => {
    keysButton?.setAttribute("aria-pressed", visible ? "true" : "false");
    if (keyBar) {
      keyBar.hidden = !visible;
    }
  };
  showKeyBar(!deps.isReadOnly() && readKeyBar());
  keysButton?.addEventListener("click", () => {
    const next = keysButton.getAttribute("aria-pressed") !== "true";
    writeKeyBar(next);
    showKeyBar(next);
  });

  root.querySelector("#term-builder")?.addEventListener("click", () => {
    builder.open(root);
  });
  root.querySelector("#term-copy")?.addEventListener("click", () => {
    termCopy.open(root, { bufferText: (maxLines) => deps.terminalView()?.bufferText(maxLines) ?? "" });
  });
  root.querySelector("#term-paste")?.addEventListener("click", () => {
    if (!deps.isReadOnly()) {
      void pasteFromClipboard();
    }
  });

  // Fullscreen is a tap, not a latch the view tracks: the browser owns the
  // state, and fullscreenchange repaints the button (maximize when
  // windowed, minimize while fullscreen). As the owner's wiring.
  const fsButton = root.querySelector<HTMLButtonElement>("#term-fullscreen");
  if (fsButton) {
    const paintFullscreen = (): void => {
      if (!fsButton.isConnected) {
        document.removeEventListener("fullscreenchange", paintFullscreen);
        return;
      }
      const active = document.fullscreenElement !== null;
      fsButton.setAttribute("aria-pressed", active ? "true" : "false");
      fsButton.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
      fsButton.title = active ? "Exit fullscreen" : "Enter fullscreen";
      fsButton.innerHTML = icon(active ? "minimize" : "maximize");
    };
    const onFullscreenTap = (): void => {
      if (document.fullscreenElement === null) {
        void document.documentElement
          .requestFullscreen({ navigationUI: "hide" })
          .catch(() => undefined);
      } else {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
    fsButton.addEventListener("click", onFullscreenTap);
    document.addEventListener("fullscreenchange", paintFullscreen);
    paintFullscreen();
    fullscreenDispose = () => {
      fsButton.removeEventListener("click", onFullscreenTap);
      document.removeEventListener("fullscreenchange", paintFullscreen);
    };
  }

  const latestButton = root.querySelector<HTMLButtonElement>("#term-latest");
  const syncLatest = (): void => {
    if (!latestButton) {
      return;
    }
    const view = deps.terminalView();
    latestButton.hidden = latestHidden(
      view?.isFollowing ?? true,
      view?.isAlternate ?? false,
      view?.pendingUpSteps ?? 0,
    );
  };
  latestButton?.addEventListener("click", () => {
    deps.terminalView()?.scrollToLatest();
    if (latestButton) {
      latestButton.hidden = true;
    }
  });
  // In the alternate buffer the button follows the pane's own scroll (as
  // the owner's); the pane outlives terminal remounts, so one listener.
  const pane = root.querySelector<HTMLElement>("#term-pane");
  if (pane) {
    const onPaneScroll = (): void => syncLatest();
    pane.addEventListener("scroll", onPaneScroll, { passive: true });
    paneScrollDispose = () => pane.removeEventListener("scroll", onPaneScroll);
  }

  // The toolbar's Paste button: clipboard text through the input frame
  // with no carriage return, or the hand-paste box when the browser
  // refuses. Watch-only guests never reach it.
  async function pasteFromClipboard(): Promise<void> {
    const bracketed = (): boolean => deps.terminalView()?.bracketedPasteOn() ?? false;
    const write = (text: string): void => {
      if (!deps.isReadOnly()) {
        deps.sendText(text);
      }
    };
    const text = await readClipboardText();
    if (text === null) {
      openPasteBox(root, { bracketed, confirm: () => true, write });
      return;
    }
    insertPaste(text, bracketed(), () => confirmPasteLines(text), write);
  }

  paintZoomLimits();

  // The first mount fits the host's columns; a remembered size wins
  // over the fit, and every later mount keeps the same size. Before the
  // first layout the pane has no width yet: the fit waits for it instead
  // of locking in the 8 px fallback.
  const applyFit = (): boolean => {
    const view = deps.terminalView();
    const paneEl = root.querySelector<HTMLElement>("#term-pane");
    if (!view || !(paneEl && paneEl.clientWidth > 0)) {
      return false;
    }
    // The fit box is the pane's content width: the pane's own clientWidth
    // still carries its padding and border, which would fit a size the
    // columns then overflow by a few pixels.
    const fitEl = paneEl.querySelector<HTMLElement>(".term-fit");
    const panePx = fitEl !== null && fitEl.clientWidth > 0 ? fitEl.clientWidth : paneEl.clientWidth;
    size = fitGuestFontSize(panePx, view.size.cols, measure);
    view.setFontSize(size);
    paintZoomLimits();
    return true;
  };

  const watchFit = (): void => {
    fitObserver?.disconnect();
    fitObserver = null;
    const paneEl = root.querySelector<HTMLElement>("#term-pane");
    if (paneEl && typeof ResizeObserver !== "undefined") {
      fitObserver = new ResizeObserver(() => {
        if (applyFit()) {
          fitObserver?.disconnect();
          fitObserver = null;
        }
      });
      fitObserver.observe(paneEl);
    }
  };

  return {
    latestButton,
    terminalMounted: () => {
      const view = deps.terminalView();
      copyFloatDispose?.();
      copyFloatDispose = null;
      if (!view) {
        return;
      }
      if (size === null) {
        if (!applyFit()) {
          watchFit();
        }
      } else {
        view.setFontSize(size);
      }
      if (pointerIsFine()) {
        view.setGuestSelect(true);
      }
      const floatButton = root.querySelector<HTMLButtonElement>("#term-copy-float");
      if (floatButton) {
        copyFloatDispose = wireCopyFloat(floatButton, view);
      }
      paintZoomLimits();
      syncLatest();
    },
    syncLatest,
    setReadOnly: (readOnly: boolean) => {
      // One pass: Keys, Builder and Paste hide or return together; the zoom
      // buttons, Copy, Fullscreen and the latest float always stay.
      for (const id of ["#term-keys", "#term-builder", "#term-paste"]) {
        const control = root.querySelector<HTMLElement>(id);
        if (control) {
          control.hidden = readOnly;
        }
      }
      showKeyBar(!readOnly && readKeyBar());
    },
    dispose: () => {
      copyFloatDispose?.();
      copyFloatDispose = null;
      fullscreenDispose?.();
      fullscreenDispose = null;
      paneScrollDispose?.();
      paneScrollDispose = null;
      fitObserver?.disconnect();
      fitObserver = null;
      builder.close();
      termCopy.close();
    },
  };
}
