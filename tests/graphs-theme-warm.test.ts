// SPDX-License-Identifier: Apache-2.0
/**
 * The graphs catalogue's warm neutral dress: the page stylesheets keep no
 * removed teal surface, and turquoise survives only where the spec allows
 * it — text links, the active tab, focus rings and the page's single
 * primary action.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lookCss, lookLinks } from "../apps/graphs/src/pages/look.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const WARM = path.join(ROOT, "apps", "graphs", "src", "pages", "theme-warm.css");

/** The dark teal surfaces the warm theme replaces. */
const REMOVED = ["#011d1c", "#012624", "#003734"];

/** The univerlab.org warm neutrals the theme must paint with. */
const REQUIRED = ["#0a0b0e", "#101218", "#23252c", "#e8e6e1", "#9a9890", "#7f7c76"];

describe("the warm neutral theme", () => {
  it("rides right after the kit's tokens, on every graphs page", () => {
    const links = lookLinks();
    const tokens = links.indexOf(`<link rel="stylesheet" href="/look/tokens.css">`);
    const warm = links.indexOf(`<link rel="stylesheet" href="/look/theme-warm.css">`);
    expect(tokens).toBeGreaterThanOrEqual(0);
    expect(warm).toBeGreaterThan(tokens);
  });

  it("paints the required warm neutrals", () => {
    const warm = readFileSync(WARM, "utf8");
    for (const value of REQUIRED) {
      expect(warm).toContain(value);
    }
  });

  it("keeps no removed teal surface value in any graphs page stylesheet", () => {
    const warm = readFileSync(WARM, "utf8");
    const page = lookCss();
    for (const value of REMOVED) {
      expect(warm).not.toContain(value);
      expect(page.toLowerCase()).not.toContain(value);
    }
  });

  it("confines turquoise to links, the active tab, focus rings and the primary action", () => {
    const allowed = [
      /^\s*a \{/,
      /:focus-visible/,
      /\.tabs a\[aria-current/,
      /\.row-name:hover/,
      /\.graph-name:hover/,
      /\.card-link:hover/,
      /\.search button:hover/,
    ];
    const lines = lookCss()
      .split("\n")
      .filter((line) => line.includes("var(--teal)") || line.includes("var(--canopy)"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(allowed.some((rule) => rule.test(line)), line).toBe(true);
    }
  });
});
