// SPDX-License-Identifier: Apache-2.0
// PWA manifest and icons: the mark reads as vivid electric turquoise
// (#52fff6) on the Liquid Abyss dark tile (#011d1c) at every size, the
// manifest declares dark-only colors, and every referenced asset resolves
// on disk and is precached for offline install.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(WEB, "public");

interface ManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: string;
}

const VIVID: [number, number, number] = [82, 255, 246];
const TILE: [number, number, number] = [1, 29, 28];
const OLD_ANY: [number, number, number] = [63, 184, 176];
const OLD_MASKABLE: [number, number, number] = [37, 118, 113];

function countPixels(data: Buffer, rgb: [number, number, number]): number {
  let count = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (data[i] === rgb[0] && data[i + 1] === rgb[1] && data[i + 2] === rgb[2]) {
      count += 1;
    }
  }
  return count;
}

function readManifest(): { background_color: string; theme_color: string; icons: ManifestIcon[] } {
  return JSON.parse(readFileSync(path.join(PUBLIC, "manifest.webmanifest"), "utf8"));
}

function readPrecacheUrls(): string[] {
  const code = readFileSync(path.join(PUBLIC, "offline-sw.js"), "utf8");
  const match = /const PRECACHE_URLS = \[([\s\S]*?)\];/.exec(code);
  expect(match).not.toBeNull();
  return [...(match?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
}

describe("PWA manifest and icons", () => {
  it("declares dark-only Liquid Abyss colors and every icon size", () => {
    const manifest = readManifest();
    expect(manifest.background_color).toBe("#011d1c");
    expect(manifest.theme_color).toBe("#011d1c");
    for (const purpose of ["any", "maskable"]) {
      for (const size of [48, 192, 512]) {
        expect(
          manifest.icons.some((icon) => icon.sizes === `${size}x${size}` && icon.purpose === purpose),
          `${purpose} ${size}x${size}`,
        ).toBe(true);
      }
    }
    expect(manifest.icons.some((icon) => icon.src === "/favicon.svg")).toBe(true);
  });

  it("resolves every icon and manifest href on disk and precaches them", () => {
    const manifest = readManifest();
    const precache = readPrecacheUrls();
    const html = readFileSync(path.join(WEB, "index.html"), "utf8");
    const hrefs = [...html.matchAll(/<link\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => /rel="(?:icon|apple-touch-icon|manifest)"/.test(tag))
      .map((tag) => (/href="([^"]+)"/.exec(tag)?.[1] ?? "") as string)
      .filter((href) => href !== "");
    expect(hrefs.length).toBeGreaterThan(0);
    for (const src of [...manifest.icons.map((icon) => icon.src), ...hrefs]) {
      const file = path.join(PUBLIC, src.replace(/^\//, ""));
      expect(existsSync(file), src).toBe(true);
      if (src !== "/favicon.svg") {
        expect(precache, src).toContain(src);
      }
    }
  });

  it("paints the favicon mark in vivid turquoise on the dark tile", () => {
    const svg = readFileSync(path.join(PUBLIC, "favicon.svg"), "utf8");
    expect(svg).toContain("#52fff6");
    expect(svg).toContain("#011d1c");
    expect(svg).not.toContain("#3fb8b0");
  });

  it.each([
    ["icon-48.png", 48],
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["icon-48-maskable.png", 48],
    ["icon-192-maskable.png", 192],
    ["icon-512-maskable.png", 512],
  ])("paints %s in vivid turquoise on the dark tile (%sx%s)", async (file, size) => {
    const { data, info } = await sharp(path.join(PUBLIC, "icons", file))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(size);
    expect(info.height).toBe(size);
    expect(countPixels(data, VIVID)).toBeGreaterThan(0);
    expect(countPixels(data, TILE)).toBeGreaterThan(0);
    expect(countPixels(data, OLD_ANY)).toBe(0);
    expect(countPixels(data, OLD_MASKABLE)).toBe(0);
  });

  // The tile is rounded: outside it an "any" icon shows the taskbar or the
  // launcher, never a white corner. A maskable one fills its square.
  it.each([
    ["icon-48.png", 0],
    ["icon-192.png", 0],
    ["icon-512.png", 0],
    ["icon-48-maskable.png", 255],
    ["icon-192-maskable.png", 255],
    ["icon-512-maskable.png", 255],
  ])("gives the corners of %s an alpha of %i", async (file, alpha) => {
    const { data, info } = await sharp(path.join(PUBLIC, "icons", file))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const last = info.width - 1;
    for (const pixel of [0, last, last * info.width, info.width * info.width - 1]) {
      expect(data[pixel * 4 + 3]).toBe(alpha);
    }
  });
});
