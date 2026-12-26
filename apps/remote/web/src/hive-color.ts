// SPDX-License-Identifier: Apache-2.0
// Colour helper for the loading hive: a #rrggbb string as RGB channels.

/** Splits a #rrggbb (or rrggbb) hex colour into its 0-255 channels. */
export function hexRgb(hex: string): [number, number, number] {
  const parts = hex.match(/\w\w/g) as string[];
  const [r, g, b] = parts.map((x) => parseInt(x, 16));
  return [r ?? 0, g ?? 0, b ?? 0];
}
