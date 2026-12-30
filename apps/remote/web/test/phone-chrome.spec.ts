// SPDX-License-Identifier: Apache-2.0
// The phone layout of the viewer, the header and the Files toolbar, measured
// from element boxes (no image snapshots). The simulated host connects the
// notification centre as the real app does, so the bell is a real bell.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { LONG_PAGE_NAME, RUN_PROBE_NAME } from "./fixtures/run-html.js";

const VIEWER_WIDTHS = [320, 360, 390, 430];

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const rect = await locator.boundingBox();
  if (rect === null) {
    throw new Error("element has no box");
  }
  return rect;
}

/** Opens the smoke session's Files page on the fake host with the run files. */
async function openFiles(page: Page): Promise<void> {
  await page.goto("/fake.html?runfile=1");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#pane-tab-files")).toBeVisible();
  await page.locator("#pane-tab-files").click();
}

/** Opens the named file of the Files page in the viewer. */
async function openViewer(page: Page, name: string): Promise<void> {
  await openFiles(page);
  await page.locator(`#files-pane .shelf-cell[title="${name}"]`).click();
  await expect(page.locator("#shelf-viewer")).toBeVisible();
}

test.describe("the notification centre on a phone", () => {
  test.use({ viewport: { width: 390, height: 640 } });

  test("the bell opens the unread row, the file opens, the row is read and the count leaves the bell", async ({ page }) => {
    await page.goto("/fake.html");
    await page.locator("#notif-bell").click();
    const row = page.locator('.notif-row.is-unread[data-notif-id="1"]');
    await expect(row).toBeVisible();
    await expect(row.locator(".sr-only")).toHaveText("unread");
    const clip = await row.locator(".sr-only").evaluate((el) => getComputedStyle(el).clipPath);
    expect(clip).toContain("inset(50%)");
    await row.click();
    await expect(page.locator("#shelf-viewer")).toBeVisible();
    await page.locator("#shelf-viewer-close").click();
    await page.locator("#session-back").click();
    await page.locator("#notif-bell").click();
    await expect(page.locator('.notif-row[data-notif-id="1"]')).not.toHaveClass(/is-unread/);
    await expect(page.locator("#notif-bell .notif-count")).toHaveCount(0);
  });
});

test.describe("the viewer bar on a phone", () => {
  test.use({ viewport: { width: 390, height: 640 } });

  for (const width of VIEWER_WIDTHS) {
    test(`at ${width} px the bar is two tidy rows with 44 px controls and no sideways scroll`, async ({ page }) => {
      expect(LONG_PAGE_NAME.length).toBe(60);
      await openViewer(page, LONG_PAGE_NAME);
      await page.setViewportSize({ width, height: 700 });
      await expect(page.locator("#shelf-attach")).toBeVisible();
      await expect(page.locator("#shelf-delete svg")).toBeVisible();

      const bar = await box(page.locator("#shelf-viewer .viewer-bar"));
      expect(bar.height).toBeLessThanOrEqual(130);

      const controls = page.locator("#shelf-viewer .viewer-bar button:visible, #shelf-viewer .viewer-bar a.viewer-download:visible");
      const rects = [];
      for (let i = 0; i < (await controls.count()); i += 1) {
        const rect = await box(controls.nth(i));
        expect(rect.width).toBeGreaterThanOrEqual(44);
        expect(rect.height).toBeGreaterThanOrEqual(44);
        rects.push(rect);
      }
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i];
          const b = rects[j];
          if (a && b) {
            const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
            expect(overlap).toBe(false);
          }
        }
      }

      const close = await box(page.locator("#shelf-viewer-close"));
      expect(close.x + close.width).toBeLessThanOrEqual(width);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways).toBeLessThanOrEqual(0);
    });
  }

  for (const width of VIEWER_WIDTHS) {
    test(`at ${width} px the Run button of an HTML file ends where the bar begins`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await openViewer(page, RUN_PROBE_NAME);
      const run = await box(page.locator("#shelf-viewer-run"));
      const bar = await box(page.locator("#shelf-viewer .viewer-bar"));
      expect(run.y + run.height).toBeLessThanOrEqual(bar.y + 0.5);
    });
  }

  test("no button of the bar wraps its text onto two lines", async ({ page }) => {
    await openViewer(page, RUN_PROBE_NAME);
    const wrapped = await page.locator("#shelf-viewer .viewer-bar button, #shelf-viewer .viewer-bar a.viewer-download").evaluateAll(
      (els) => els.filter((el) => el.getBoundingClientRect().height > 60).length,
    );
    expect(wrapped).toBe(0);
  });
});

test.describe("the header and the Files toolbar on a phone", () => {
  for (const width of [360, 390]) {
    test(`at ${width} px the header controls share one row under the logo`, async ({ page }) => {
      await page.setViewportSize({ width, height: 640 });
      await page.goto("/fake.html");
      // One row means shared vertical centres: a 24 px chip and a 44 px
      // button share a centre line, not a top edge.
      const bell = await box(page.locator("#notif-bell"));
      const centre = bell.y + bell.height / 2;
      for (const selector of ["#settings-open", "#account", ".topbar .host", "#conn-disconnect"]) {
        const rect = await box(page.locator(selector));
        expect(Math.abs(rect.y + rect.height / 2 - centre)).toBeLessThanOrEqual(1);
      }
      const strip = page.locator(".topbar .metrics-strip");
      if ((await strip.count()) > 0) {
        expect((await box(strip)).y).toBeGreaterThan(bell.y);
      }
    });
  }

  test("at 390 px Upload, the order button and the view switch share one row with the home tabs' gap", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 640 });
    await openFiles(page);
    const upload = await box(page.locator(".shelf-upload"));
    const order = await box(page.locator(".shelf-controls button").first());
    const view = await box(page.locator(".shelf-view-toggle"));
    const tabGap = await page.locator(".pane-tabs").first().evaluate((el) => parseFloat(getComputedStyle(el).columnGap));
    expect(tabGap).toBeGreaterThan(0);
    expect(Math.abs(order.y - upload.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(view.y - upload.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(order.x - (upload.x + upload.width) - tabGap)).toBeLessThanOrEqual(1);
    expect(Math.abs(view.x - (order.x + order.width) - tabGap)).toBeLessThanOrEqual(1);
  });
});
