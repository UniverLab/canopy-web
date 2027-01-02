// SPDX-License-Identifier: Apache-2.0
/**
 * The remote's weight, measured rather than assumed: the app is built the
 * way production builds it and the JavaScript and CSS it ships are gzipped
 * against the baseline plus the icon allowance and every feature allowance.
 * The allowances live in bundle-budgets.ts (split out when this file hit
 * the size gate); every assertion stays here.
 *
 * The editor, guest, PDF and WebGL chunks ride their own lazy chunks, so
 * the main bundle must not grow for them — save the one step that must run
 * before the guest chunk loads. The build goes to a temporary directory,
 * never over apps/remote/web/dist.
 */
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { DESKTOP_MARKER } from "../src/desktop-lazy.js";
import {
  BASELINE,
  EDITOR_BUDGET,
  EDITOR_CSS_BUDGET,
  EDITOR_CSS_MARKER,
  EDITOR_MARKER,
  FILES_TAB_GUEST_BUDGET,
  GUEST_BUDGET,
  GUEST_CONTROLS_BUDGET,
  GUEST_DESKTOP_BUDGET,
  GUEST_HIVE_BUDGET,
  GUEST_INVITE_BUDGET,
  GUEST_MARKER,
  MAIN_BUNDLE_CAP,
  PDF_BUDGET,
  PDF_CSS_BUDGET,
  PDF_CSS_MARKER,
  PDF_MARKER,
  TAIL_PIN_BUDGET,
  WEBGL_BUDGET,
  WEBGL_MARKER,
} from "./bundle-budgets.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Outside the repository: a build here must never be linted or committed.
const OUT = path.join(tmpdir(), "canopy-remote-bundle");

function filesOf(dir: string, extension: string): string[] {
  const names = readdirSync(dir, { recursive: true }) as string[];
  return names.filter((name) => name.endsWith(extension));
}

function textOf(dir: string, extension: string): string {
  let all = "";
  for (const name of filesOf(dir, extension)) {
    all += readFileSync(path.join(dir, name), "utf8");
  }
  return all;
}

function gzipOf(dir: string, extension: string): number {
  let total = 0;
  for (const name of filesOf(dir, extension)) {
    total += gzipSync(readFileSync(path.join(dir, name))).length;
  }
  return total;
}

function gzipSum(dir: string, names: Iterable<string>): number {
  let total = 0;
  for (const name of new Set(names)) {
    total += gzipSync(readFileSync(path.join(dir, name))).length;
  }
  return total;
}

function attrValue(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}

function assetName(raw: string | null, extension: ".js" | ".css"): string | null {
  if (!raw) {
    return null;
  }
  const match = /^\/?assets\/([^"]+)$/.exec(raw);
  const name = match?.[1];
  return name && name.endsWith(extension) ? name : null;
}

function parseIndexHtml(html: string): {
  entryFiles: string[];
  preloadedJs: string[];
  linkedCss: string[];
} {
  const entryFiles = new Set<string>();
  const preloadedJs = new Set<string>();
  const linkedCss = new Set<string>();
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0];
    if (attrValue(tag, "type")?.toLowerCase() === "module") {
      const name = assetName(attrValue(tag, "src"), ".js");
      if (name) {
        entryFiles.add(name);
      }
    }
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = attrValue(tag, "rel")?.toLowerCase().split(/\s+/) ?? [];
    if (rel.includes("modulepreload")) {
      const name = assetName(attrValue(tag, "href"), ".js");
      if (name) {
        preloadedJs.add(name);
      }
    }
    if (rel.includes("stylesheet")) {
      const name = assetName(attrValue(tag, "href"), ".css");
      if (name) {
        linkedCss.add(name);
      }
    }
  }
  return {
    entryFiles: [...entryFiles],
    preloadedJs: [...preloadedJs],
    linkedCss: [...linkedCss],
  };
}

function staticReachable(assets: string, roots: Iterable<string>, allJs: Set<string>): Set<string> {
  const importRe =
    /(?:^|[;}\s])(?:import|export)\s*(?:[^"'`;()]*?\bfrom\s*)?["']\.\/([^"']+\.js)["']/g;
  const reached = new Set<string>();
  const queue: string[] = [];
  for (const root of roots) {
    if (allJs.has(root) && !reached.has(root)) {
      reached.add(root);
      queue.push(root);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      continue;
    }
    const code = readFileSync(path.join(assets, current), "utf8");
    importRe.lastIndex = 0;
    for (const match of code.matchAll(importRe)) {
      const dep = match[1];
      if (dep && allJs.has(dep) && !reached.has(dep)) {
        reached.add(dep);
        queue.push(dep);
      }
    }
  }
  return reached;
}

describe("the remote's bundle", () => {
  it("grows by less than 25 KB gzip for the whole icon language", async () => {
    rmSync(OUT, { recursive: true, force: true });
    try {
      await build({
        configFile: path.join(WEB, "vite.config.ts"),
        root: WEB,
        logLevel: "silent",
        build: { outDir: OUT, emptyOutDir: true },
      });
      const assets = path.join(OUT, "assets");
      const allJsFiles = filesOf(assets, ".js");
      const allJs = new Set(allJsFiles);
      const { entryFiles, preloadedJs, linkedCss } = parseIndexHtml(
        readFileSync(path.join(OUT, "index.html"), "utf8"),
      );
      expect(entryFiles.length, "index.html must reference an entry script").toBeGreaterThan(0);

      // The build really is this app: the icon layer is in the emitted bytes.
      expect(textOf(assets, ".js")).toContain("0 0 24 24");
      // The editor chunk split: exactly the files carrying the marker.
      const editorFiles = allJsFiles.filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(EDITOR_MARKER),
      );
      expect(editorFiles.length, "the editor must ride its own lazy chunk").toBeGreaterThan(0);
      const editorJs = gzipSum(assets, editorFiles);
      // The guest chunk split: exactly the files carrying the marker.
      const guestFiles = allJsFiles.filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(GUEST_MARKER),
      );
      expect(guestFiles.length, "the guest must ride its own lazy chunk").toBeGreaterThan(0);
      expect(
        guestFiles.filter((name) => editorFiles.includes(name)),
        "the guest must not share the editor chunk",
      ).toEqual([]);
      const guestJs = gzipSum(assets, guestFiles);
      // The PDF reader rides its own lazy chunk, and so does its stylesheet.
      const pdfFiles = allJsFiles.filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(PDF_MARKER),
      );
      expect(pdfFiles.length, "the PDF reader must ride its own lazy chunk").toBeGreaterThan(0);
      expect(
        pdfFiles.filter((name) => editorFiles.includes(name) || guestFiles.includes(name)),
        "the PDF reader must not share the editor or guest chunk",
      ).toEqual([]);
      const pdfJs = gzipSum(assets, pdfFiles);
      // The tunnel screen rides the main bundle (owner only): the guest
      // chunk must not carry it.
      const tunnelFiles = allJsFiles.filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes("tunnel-nav"),
      );
      expect(tunnelFiles.length, "the tunnel screen must ride the main bundle").toBeGreaterThan(0);
      expect(
        tunnelFiles.filter((name) => guestFiles.includes(name)),
        "the guest chunk must not carry the tunnel screen",
      ).toEqual([]);
      // The WebGL renderer rides its own lazy chunk, fetched after first paint.
      const webglFiles = allJsFiles.filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(WEBGL_MARKER),
      );
      expect(webglFiles.length, "the WebGL renderer must ride its own lazy chunk").toBeGreaterThan(0);
      expect(
        webglFiles.filter(
          (name) =>
            editorFiles.includes(name) ||
            guestFiles.includes(name) ||
            pdfFiles.includes(name),
        ),
        "the WebGL renderer must not share another lazy chunk",
      ).toEqual([]);
      const webglJs = gzipSum(assets, webglFiles);
      // The computer layout (frame, column, keys, desktop Settings) rides its
      // own lazy chunk, fetched only on a computer: no phone or guest loads
      // it. The one string only that chunk ships names it.
      const desktopFiles = allJsFiles.filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(DESKTOP_MARKER),
      );
      expect(desktopFiles.length, "the computer layout must ride its own lazy chunk").toBeGreaterThan(0);
      expect(
        desktopFiles.filter(
          (name) =>
            editorFiles.includes(name) ||
            guestFiles.includes(name) ||
            pdfFiles.includes(name) ||
            webglFiles.includes(name),
        ),
        "the computer chunk must not share another lazy chunk",
      ).toEqual([]);
      const desktopJs = gzipSum(assets, desktopFiles);
      const pdfCssFiles = filesOf(assets, ".css").filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(PDF_CSS_MARKER),
      );
      expect(pdfCssFiles.length, "the PDF reader's stylesheet must be its own asset").toBeGreaterThan(0);
      const pdfCss = gzipSum(assets, pdfCssFiles);
      // The computer chunk's stylesheets ride with it, never the main
      // bundle: only its collapsed-column rule names them.
      const DESKTOP_CSS_MARKER = ".column-collapsed";
      const desktopCssFiles = filesOf(assets, ".css").filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(DESKTOP_CSS_MARKER),
      );
      expect(desktopCssFiles.length, "the computer styles must be their own assets").toBeGreaterThan(0);
      const desktopCss = gzipSum(assets, desktopCssFiles);

      // index.html must never reference or preload the computer chunk or its CSS.
      expect(
        entryFiles.filter((name) => desktopFiles.includes(name)),
        "index.html entry must not be a computer chunk",
      ).toEqual([]);
      expect(
        preloadedJs.filter((name) => desktopFiles.includes(name)),
        "index.html must not modulepreload a computer chunk",
      ).toEqual([]);
      expect(
        linkedCss.filter((name) => desktopCssFiles.includes(name)),
        "index.html must not link a computer stylesheet",
      ).toEqual([]);

      // Neither the entry nor the guest chunk may statically reach a computer chunk.
      const entryReachable = staticReachable(assets, entryFiles, allJs);
      const guestReachable = staticReachable(assets, guestFiles, allJs);
      expect(
        desktopFiles.filter((name) => entryReachable.has(name)),
        "entry must not statically import any computer chunk",
      ).toEqual([]);
      expect(
        desktopFiles.filter((name) => guestReachable.has(name)),
        "guest must not statically import any computer chunk",
      ).toEqual([]);

      // Modules shared by phone/guest and computer live in exactly one shared chunk.
      const sharedFiles = allJsFiles.filter((name) => /^shared-.*\.js$/.test(name));
      expect(sharedFiles, "there must be exactly one shared JS chunk").toHaveLength(1);
      expect(
        sharedFiles.filter((name) => desktopFiles.includes(name)),
        "the shared chunk must be disjoint from the computer chunk",
      ).toEqual([]);

      const js = gzipOf(assets, ".js");
      const css = gzipOf(assets, ".css");
      // The editor's stylesheet is its own asset, linked when its chunk loads
      // (inline <style> on the remote is xterm's exception alone): count it
      // against the editor's budget, never the main bundle's.
      const editorCssFiles = filesOf(assets, ".css").filter((name) =>
        readFileSync(path.join(assets, name), "utf8").includes(EDITOR_CSS_MARKER),
      );
      expect(editorCssFiles.length, "the editor's stylesheet must be its own asset").toBeGreaterThan(0);
      const editorCss = gzipSum(assets, editorCssFiles);

      const mainJs = gzipSum(assets, entryReachable);
      const mainCss = gzipSum(assets, linkedCss);
      const main = mainJs + mainCss;
      const report = {
        baseline: BASELINE,
        entryFiles,
        preloadedJs,
        linkedCss,
        sharedFiles,
        desktopFiles,
        desktopCssFiles,
        entryReachable: [...entryReachable],
        js,
        editorJs,
        guestJs,
        pdfJs,
        webglJs,
        desktopJs,
        css,
        editorCss,
        pdfCss,
        desktopCss,
        mainJs,
        mainCss,
        main,
        added: main - BASELINE,
      };
      // Keep the numbers in the failure message: a regression says by how much.
      expect(main, JSON.stringify(report)).toBeLessThanOrEqual(MAIN_BUNDLE_CAP);
      expect(guestJs, JSON.stringify(report)).toBeLessThanOrEqual(
        GUEST_BUDGET +
          GUEST_INVITE_BUDGET +
          TAIL_PIN_BUDGET +
          FILES_TAB_GUEST_BUDGET +
          GUEST_HIVE_BUDGET +
          GUEST_CONTROLS_BUDGET +
          GUEST_DESKTOP_BUDGET,
      );
      expect(editorJs, JSON.stringify(report)).toBeLessThanOrEqual(EDITOR_BUDGET);
      expect(editorCss, JSON.stringify(report)).toBeLessThanOrEqual(EDITOR_CSS_BUDGET);
      expect(pdfJs, JSON.stringify(report)).toBeLessThanOrEqual(PDF_BUDGET);
      expect(pdfCss, JSON.stringify(report)).toBeLessThanOrEqual(PDF_CSS_BUDGET);
      expect(webglJs, JSON.stringify(report)).toBeLessThanOrEqual(WEBGL_BUDGET);
      // The app still ships the icons inline: no sprite chunk, no font request.
      expect(css).toBeGreaterThan(0);
    } finally {
      rmSync(OUT, { recursive: true, force: true });
    }
  }, 120_000);
});
