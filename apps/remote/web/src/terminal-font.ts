// SPDX-License-Identifier: Apache-2.0
// The terminal face is JetBrains Mono (self-hosted, unsubset, see
// terminal-font.css). xterm measures its cell size when it opens, so the
// terminal must not open before the face is there — otherwise a Latin
// fallback sets the cell size and the box drawing of a canopy session
// misaligns. We wait for document.fonts.load, but never longer than 1.5 s:
// a slow network must not leave the operator with no terminal at all.

export const TERMINAL_FONT_FAMILY = '"JetBrains Mono", "Canopy Symbols", ui-monospace, monospace';
export const TERMINAL_FONT_SIZE = 14;
// The computer layout draws the terminal at its final size (no
// transform), so the DPR-1 face is the CSS size it shows at: 16 px, one
// step above the 14 px default, keeps the hyphen legible (audit U5,
// 2026-11-01) while the operating system smooths the glyphs on the DOM
// renderer. DPR 2+ keeps the 14 px default.
export const TERMINAL_FONT_SIZE_DPR1 = 16;
/** Deprecated alias: the DPR-1 face size (16), kept for its import sites. */
export const TERMINAL_FONT_SIZE_DESKTOP_DPR1 = TERMINAL_FONT_SIZE_DPR1;
// A DPR at or below 1.05 counts as DPR 1: common desktop monitors and the
// window sizes of a zoomed-out browser tab land here, and fractional
// scales above it (125 %, 150 %) already rasterise a thicker stroke.
export const TERMINAL_DPR_1_LIMIT = 1.05;
export const TERMINAL_FONT_SPEC = `${TERMINAL_FONT_SIZE_DPR1}px "JetBrains Mono"`;
// A sample from the symbols face's own range: the load below only counts
// when the browser matched this text to the Canopy Symbols face.
export const TERMINAL_SYMBOL_SPEC = `${TERMINAL_FONT_SIZE}px "Canopy Symbols"`;
export const TERMINAL_SYMBOL_SAMPLE = "⏵";

// The size createXtermHandle opens with: 16 px at DPR 1 and below, 14 px
// everywhere else. An unknown or invalid DPR counts as DPR 1: the
// thinnest known case decides, and legible beats sharp.
export function terminalFontSizeForDpr(dpr: number | undefined | null): number {
  if (!(dpr != null && dpr > TERMINAL_DPR_1_LIMIT)) {
    return TERMINAL_FONT_SIZE_DPR1;
  }
  return TERMINAL_FONT_SIZE;
}
export const TERMINAL_FONT_TIMEOUT_MS = 1500;

// Null means there is nothing to wait for (no Font Loading API, as in
// happy-dom), so the caller can open the terminal synchronously.
export function terminalFontGate(): Promise<void> | null {
  if (typeof document === "undefined") {
    return null;
  }
  const fonts = document.fonts;
  if (!fonts || typeof fonts.load !== "function") {
    return null;
  }
  // Both faces under one timer: xterm's WebGL atlas caches a rasterised
  // glyph, so the symbols face must be ready before the first paint, and
  // a slow network must still not leave the operator with no terminal.
  let loaded: Promise<unknown>;
  try {
    loaded = Promise.all([
      fonts.load(TERMINAL_FONT_SPEC),
      fonts.load(TERMINAL_SYMBOL_SPEC, TERMINAL_SYMBOL_SAMPLE),
    ]);
  } catch {
    return null;
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, TERMINAL_FONT_TIMEOUT_MS);
    const settle = (): void => {
      clearTimeout(timer);
      resolve();
    };
    loaded.then(settle, settle);
  });
}
