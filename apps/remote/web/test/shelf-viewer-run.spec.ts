// SPDX-License-Identifier: Apache-2.0
// The running page's isolation in a real browser, through the viewer itself:
// fake.html?runfile=1 puts two HTML files on the smoke shelf (fake-host.ts),
// one with scripts and one without. The page with scripts starts in the
// viewer's frame (sandbox="allow-scripts", src="/run/") as soon as it opens,
// which is served with the production /run/* policy from public/_headers.
// The probes must fail where the isolation says they fail, and Disable JS
// or a file change must remove the frame.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { RUN_PROBE_NAME, STILL_PAGE_NAME } from "./fixtures/run-html.js";

// The /run/* block of public/_headers, read from the file itself so the
// test cannot drift from the production policy.
const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
const runBlock = headers.split("\n\n").find((block) => block.startsWith("/run/*")) ?? "";
const RUN_CSP = (runBlock.split("\n").find((line) => line.trim().startsWith("Content-Security-Policy:")) ?? "")
  .trim()
  .slice("Content-Security-Policy:".length)
  .trim();

const loader = readFileSync(new URL("../public/run/index.html", import.meta.url), "utf8");

test.beforeEach(async ({ page }) => {
  // The dev server does not send _headers: the production policy of /run/ is
  // put on the same document here, so the frame is isolated as in production.
  await page.route("**/run/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: { "content-security-policy": RUN_CSP },
      body: loader,
    }),
  );
});

/** Opens the fake shelf with the run files and the named file in the viewer. */
async function openShelfFile(page: import("@playwright/test").Page, name: string): Promise<void> {
  await page.goto("/fake.html?runfile=1");
  // The fake host opens on the home: the smoke session holds the shelf.
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#pane-tab-files")).toBeVisible();
  await page.locator("#pane-tab-files").click();
  await page.locator(`#files-pane .shelf-cell[title="${name}"]`).click();
  await expect(page.locator("#shelf-viewer")).toBeVisible();
}

test("a page with scripts runs on open: the animation moves and the probes fail", async ({ page }) => {
  await openShelfFile(page, RUN_PROBE_NAME);
  await expect(page.locator("#shelf-viewer-run")).toBeVisible();
  await expect(page.locator("#shelf-viewer-run")).toHaveText("Disable JS");
  await expect(page.locator("#shelf-viewer-run-frame")).toBeVisible();

  const frame = page.frameLocator("#shelf-viewer-run-frame");
  await expect(frame.locator("#probes")).toContainText('"storage"');

  const before = await frame.locator("#mover").evaluate((el) => (el as HTMLElement).style.transform);
  await frame.locator("#scroller").hover();
  await page.mouse.wheel(0, 200);
  await expect
    .poll(() => frame.locator("#mover").evaluate((el) => (el as HTMLElement).style.transform))
    .not.toBe(before);
  // The scroll belongs to the page: the viewer stays open on the same file.
  await expect(page.locator("#shelf-viewer")).toBeVisible();
  await expect(page.locator("#shelf-viewer-run-frame")).toBeVisible();

  const probes = JSON.parse((await frame.locator("#probes").textContent()) ?? "{}") as Record<string, string>;
  expect(probes.fetch).toBe("blocked");
  expect(probes.image).toBe("blocked");
  expect(probes.parentDocument).toBe("blocked");
  expect(probes.storage).toBe("blocked");
  // Opaque origin: the page cannot read the Remote's origin.
  expect(probes.origin).toBe("null");
});

test("Disable JS removes the running frame and brings the still view back", async ({ page }) => {
  await openShelfFile(page, RUN_PROBE_NAME);
  await expect(page.locator("#shelf-viewer-run-frame")).toHaveCount(1);
  await page.locator("#shelf-viewer-run").click();
  await expect(page.locator("#shelf-viewer-run-frame")).toHaveCount(0);
  await expect(page.locator("#shelf-viewer-run")).toHaveText("Enable JS");
  await expect(page.locator("#shelf-viewer-html")).toBeVisible();
});

test("changing file removes the running frame", async ({ page }) => {
  await openShelfFile(page, RUN_PROBE_NAME);
  await expect(page.locator("#shelf-viewer-run-frame")).toHaveCount(1);
  await page.locator('#shelf-viewer [aria-label="Next file"]').click();
  await expect(page.locator("#shelf-viewer-run-frame")).toHaveCount(0);
});

test("an HTML file without scripts has no Enable JS button", async ({ page }) => {
  await openShelfFile(page, STILL_PAGE_NAME);
  await expect(page.locator("#shelf-viewer-html")).toBeVisible();
  await expect(page.locator("#shelf-viewer-run")).toBeHidden();
  await expect(page.locator("#shelf-viewer-run-frame")).toHaveCount(0);
});

/** WCAG contrast of each named control's text on its own opaque background. */
async function contrastOf(page: import("@playwright/test").Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) {
      throw new Error(`no ${sel}`);
    }
    const style = getComputedStyle(el);
    const parse = (css: string): number[] => (css.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]): number => {
      const f = (v: number): number => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const bg = parse(style.backgroundColor);
    if (bg.length === 4 && bg[3] < 1) {
      throw new Error(`${sel} background is not solid: ${style.backgroundColor}`);
    }
    const hi = Math.max(lum(parse(style.color)), lum(bg));
    const lo = Math.min(lum(parse(style.color)), lum(bg));
    return (hi + 0.05) / (lo + 0.05);
  }, selector);
}

test("the Enable and Disable JS controls and the note read on a white page", async ({ page }) => {
  await openShelfFile(page, RUN_PROBE_NAME);
  await expect(page.locator("#shelf-viewer-run")).toHaveText("Disable JS");
  await expect(page.locator("#shelf-viewer-run-note")).toBeVisible();
  expect(await contrastOf(page, "#shelf-viewer-run")).toBeGreaterThanOrEqual(4.5);
  expect(await contrastOf(page, "#shelf-viewer-run-note")).toBeGreaterThanOrEqual(4.5);
  await page.locator("#shelf-viewer-run").click();
  await expect(page.locator("#shelf-viewer-run")).toHaveText("Enable JS");
  expect(await contrastOf(page, "#shelf-viewer-run")).toBeGreaterThanOrEqual(4.5);
  const border = await page.locator("#shelf-viewer-run").evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(border).not.toBe("0px");
});
