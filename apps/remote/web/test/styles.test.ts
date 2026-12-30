// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The meaning tints in the remote's stylesheet: the New dialog's yolo row
 * (the checked row wears the warn tint) and the error label ink beside
 * its block.
 */
describe("web/src/styles.css", () => {
  const resolveFromRoot = (path: string): string =>
    isAbsolute(path) ? path : join(process.cwd(), path);

  const styles = readFileSync(resolveFromRoot("apps/remote/web/src/styles.css"), "utf8");

  it("tints a checked yolo row with the warn tint", () => {
    expect(styles).toContain(".yolo-row:has(input:checked)");
    const rule = styles.slice(styles.indexOf(".yolo-row:has(input:checked)"));
    expect(rule.slice(0, rule.indexOf("}"))).toContain("var(--tint-warn)");
  });

  it("labels error blocks in the error ink", () => {
    for (const selector of [
      ".sheet-error:not(:empty)::before",
      "#pair-error:not(:empty)::before",
      ".signout-error:not(:empty)::before",
    ]) {
      expect(styles, selector).toContain(selector);
    }
    expect(styles).toContain('content: "Error: "');
    expect(styles).toContain("color: var(--err-label)");
  });

  it("keeps the single teal fill on primary buttons", () => {
    const rule = styles.slice(styles.indexOf("button.primary"));
    expect(rule.slice(0, rule.indexOf("}"))).toContain("background: var(--accent)");
  });

  it("confines the honeycomb to the header band over a flat body", () => {
    // The body is the flat home surface, never the honeycomb's stage.
    expect(styles).toContain("body {\n  background: var(--home-bg);");
    // The host rides the sticky band, clipping its own canvas — the bar
    // itself must not clip, or the account menu is cut off.
    const fondo = styles.slice(styles.indexOf(".fondo {"));
    const fondoRule = fondo.slice(0, fondo.indexOf("}"));
    expect(fondoRule).toContain("position: absolute");
    expect(fondoRule).not.toContain("position: fixed");
    expect(fondoRule).toContain("overflow: hidden");
    expect(fondoRule).not.toContain("opacity");
    const topbar = styles.slice(styles.indexOf(".topbar {"));
    const topbarRule = topbar.slice(0, topbar.indexOf("}"));
    expect(topbarRule).toContain("background: var(--bg-deep)");
    expect(topbarRule).not.toContain("overflow");
    // The header's row paints above the host, the band's first child.
    const inner = styles.slice(styles.indexOf(".topbar-inner {"));
    const innerRule = inner.slice(0, inner.indexOf("}"));
    expect(innerRule).toContain("position: relative");
    expect(innerRule).toContain("z-index: 1");
    // No view dims a page-wide layer anymore: there is none.
    expect(styles).not.toContain("body[data-view=");
  });

  it("sets the colophon link gap to match the 0.85rem site link face", () => {
    expect(styles).toContain("column-gap: 1.275rem;");
    expect(styles).toContain("content: none;");
  });

  it("pins the home palette to the dark TUI surface past 7:1", () => {
    // The home tokens alias the TUI surface tokens, never a wash.
    expect(styles).toContain("--home-bg: var(--bg-deep);");
    expect(styles).toContain("--home-ink: var(--surface-ink);");
    // The body paints the home pair.
    const body = styles.slice(styles.indexOf("body {\n  background: var(--home-bg);"));
    expect(body.slice(0, body.indexOf("}"))).toContain("color: var(--home-ink);");
    // Session rows and the status card keep the raised surface.
    for (const selector of [".session-row {", ".settings-section {"]) {
      const rule = styles.slice(styles.indexOf(selector));
      const block = rule.slice(0, rule.indexOf("}"));
      expect(block, selector).toContain("background: var(--surface-bg-raise);");
      expect(block, selector).not.toContain("teal");
      expect(block, selector).not.toContain("accent");
      expect(block, selector).not.toContain("gradient");
    }
    // The resolved pair clears the 7:1 body floor (WCAG relative
    // luminance over the sRGB channel linearization).
    const tokens = readFileSync(resolveFromRoot("packages/look/tokens.css"), "utf8");
    const vars = new Map<string, string>();
    for (const source of [tokens, styles]) {
      for (const match of source.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
        vars.set(match[1], match[2].trim());
      }
    }
    const resolve = (value: string): string => {
      const ref = value.match(/^var\(--([\w-]+)\)$/);
      return ref !== null && vars.has(ref[1]) ? resolve(vars.get(ref[1]) as string) : value;
    };
    const channel = (hex: string, at: number): number => {
      const v = parseInt(hex.slice(at, at + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string): number =>
      0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
    const bg = luminance(resolve("var(--home-bg)"));
    const ink = luminance(resolve("var(--home-ink)"));
    const contrast = (Math.max(bg, ink) + 0.05) / (Math.min(bg, ink) + 0.05);
    expect(contrast).toBeGreaterThanOrEqual(7);
  });

  it("centers videos on the shelf viewer stage while keeping markdown and HTML scrollable", () => {
    const stageStart = styles.indexOf(".viewer-stage {");
    expect(stageStart).toBeGreaterThanOrEqual(0);
    const stageBlock = styles.slice(stageStart, styles.indexOf("}", stageStart));
    expect(stageBlock).toContain("display: grid;");
    expect(stageBlock).toContain("place-items: center;");
    expect(stageBlock).toContain("overflow: hidden;");

    const videoStart = styles.indexOf(".viewer-video {");
    expect(videoStart).toBeGreaterThanOrEqual(0);
    const videoBlock = styles.slice(videoStart, styles.indexOf("}", videoStart));
    expect(videoBlock).toContain("max-width: 100%;");
    expect(videoBlock).toContain("max-height: 100%;");
    expect(videoBlock).toContain("min-width: 0;");
    expect(videoBlock).toContain("min-height: 0;");

    const videoStageStart = styles.indexOf('.viewer-stage[data-kind="video"]');
    expect(videoStageStart).toBeGreaterThanOrEqual(0);
    const videoStageBlock = styles.slice(videoStageStart, styles.indexOf("}", videoStageStart));
    expect(videoStageBlock).not.toContain("display: block;");
    expect(videoStageBlock).not.toContain("overflow: auto;");
    expect(videoStageBlock).toContain("touch-action: auto;");
    expect(videoStageBlock).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(videoStageBlock).toContain("grid-template-rows: minmax(0, 1fr);");

    const docStageStart = styles.indexOf('.viewer-stage[data-kind="markdown"]');
    expect(docStageStart).toBeGreaterThanOrEqual(0);
    const docStageEnd = styles.indexOf("}", docStageStart);
    const docStageSelector = styles.slice(docStageStart, styles.indexOf("{", docStageStart));
    const docStageBlock = styles.slice(styles.indexOf("{", docStageStart), docStageEnd);
    expect(docStageSelector).toContain('.viewer-stage[data-kind="html"]');
    expect(docStageSelector).not.toContain('data-kind="video"');
    expect(docStageBlock).toContain("display: block;");
    expect(docStageBlock).toContain("overflow: auto;");
    expect(docStageBlock).toContain("touch-action: pan-y;");
  });

  it("fits viewer images and videos to the free stage with no scrollbar", () => {
    const bar = readFileSync(resolveFromRoot("apps/remote/web/src/shelf-viewer-bar.css"), "utf8");
    for (const selector of [".viewer-img,", ".viewer-video {"]) {
      expect(bar, selector).toContain(selector);
    }
    const mediaStart = bar.indexOf(".viewer-img,");
    expect(mediaStart).toBeGreaterThanOrEqual(0);
    const mediaBlock = bar.slice(mediaStart, bar.indexOf("}", mediaStart));
    expect(mediaBlock).toContain("width: auto;");
    expect(mediaBlock).toContain("height: auto;");
    expect(mediaBlock).toContain("max-width: 100%;");
    expect(mediaBlock).toContain("max-height: 100%;");
    expect(mediaBlock).toContain("object-fit: contain;");
  });

  it("reveals toolbar tool names on press and keyboard focus, and fits one row on phones", () => {
    const tooltipStart = styles.indexOf(".term-controls button:active::after");
    expect(tooltipStart).toBeGreaterThanOrEqual(0);
    const tooltipSelector = styles.slice(tooltipStart, styles.indexOf("{", tooltipStart));
    const tooltipBlock = styles.slice(styles.indexOf("{", tooltipStart), styles.indexOf("}", tooltipStart));
    expect(tooltipSelector).toContain(".term-controls button:focus-visible::after");
    expect(tooltipBlock).toContain("content: attr(aria-label);");

    const phoneStart = styles.indexOf("  .term-controls {");
    expect(phoneStart).toBeGreaterThanOrEqual(0);
    const phoneRow = styles.slice(phoneStart, styles.indexOf("}", phoneStart));
    expect(phoneRow).toContain("flex-wrap: nowrap;");
    expect(phoneRow).toContain("overflow-x: visible;");
    expect(phoneRow).not.toContain("overflow-x: auto;");

    const phoneBtnStart = styles.indexOf("  .term-controls button {", phoneStart);
    expect(phoneBtnStart).toBeGreaterThanOrEqual(0);
    const phoneBtn = styles.slice(phoneBtnStart, styles.indexOf("}", phoneBtnStart));
    expect(phoneBtn).toContain("flex: 1 1 0;");
    expect(phoneBtn).toContain("min-width: 0;");
    expect(phoneBtn).toContain("min-height: 44px;");
    expect(styles).toContain(".term-controls button span {\n    display: none;");
  });
});
