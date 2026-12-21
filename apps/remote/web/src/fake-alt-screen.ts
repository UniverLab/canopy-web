// SPDX-License-Identifier: Apache-2.0
// The fullscreen fixture for the alternate-buffer e2e: cursor-addressed
// numbered rows 01–24 painted into the alternate screen, the way a TUI
// paints a frame. Row 12 fills all 80 columns so the e2e can prove the
// right edge survives the fit. Split out of fake-host.ts (size gate).

const ALT_ENTER = "\x1b[?1049h";

export const ALT_EXIT = "\x1b[?1049l";

function altRow(n: number, cols: number, fullWidth: boolean): string {
  const label = `alt-row ${String(n).padStart(2, "0")}`;
  if (fullWidth) {
    const tail = "|END";
    const fill = Math.max(0, cols - label.length - 1 - tail.length);
    return `\x1b[${n};1H${label}-${"w".repeat(fill)}${tail}`;
  }
  return `\x1b[${n};1H${label} · fullscreen ${n}`;
}

export function buildAltScreen(rows: number, cols: number): string {
  const full = Math.min(12, Math.max(1, Math.floor(rows / 2) || 1));
  const safeRows = Math.max(1, rows);
  const safeCols = Math.max(20, cols);
  return (
    ALT_ENTER +
    Array.from({ length: safeRows }, (_, i) => altRow(i + 1, safeCols, i + 1 === full)).join("")
  );
}
