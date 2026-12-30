// SPDX-License-Identifier: Apache-2.0
// The pane order at 390x844: the home reads Files, Sessions, Graphs and
// the session reads Files, Session, Graphs. The tab strips show that order,
// a swipe moves one pane per gesture in either direction, and neither the
// home nor the session wraps around at its ends.
import { expect, test, type Page } from "@playwright/test";

test.use({ hasTouch: true });

interface Point {
  x: number;
  y: number;
}

async function center(page: Page, selector: string): Promise<Point> {
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`no box for ${selector}`);
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// One finger from `from` to `to` through CDP touch events: a fast swipe
// (two moves, 30 ms apart) stays well under the 500 ms swipe budget.
async function swipe(page: Page, from: Point, to: Point): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (const step of [0.5, 1]) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: from.x + (to.x - from.x) * step, y: from.y + (to.y - from.y) * step, id: 1 },
        ],
      });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach().catch(() => {});
  }
}

/** A finger moves 150 px left: the pane on the right of the current one. */
async function swipeLeft(page: Page, selector: string): Promise<void> {
  const from = await center(page, selector);
  await swipe(page, from, { x: from.x - 150, y: from.y });
}

/** A finger moves 150 px right: the pane on the left of the current one. */
async function swipeRight(page: Page, selector: string): Promise<void> {
  const from = await center(page, selector);
  await swipe(page, from, { x: from.x + 150, y: from.y });
}

async function tabOrder(page: Page, rowSelector: string): Promise<(string | null)[]> {
  return page
    .locator(`${rowSelector} [role="tab"]`)
    .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-tab") ?? tab.id));
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
});

test("the home reads Files, Sessions, Graphs and swipes one pane at a time", async ({ page }) => {
  expect(await tabOrder(page, ".tab-switch")).toEqual(["files", "sessions", "graphs"]);
  const row = page.locator(".swipe-panes").first();
  await expect(row).toHaveAttribute("data-pane", "sessions");

  // Sessions is the middle pane: a right swipe reveals Files, a left one Graphs.
  await swipeRight(page, ".swipe-panes");
  await expect(row).toHaveAttribute("data-pane", "files");
  await expect(page.locator('[data-tab="files"]')).toHaveAttribute("aria-selected", "true");

  // Files is the first pane: a further right swipe does nothing.
  await swipeRight(page, ".swipe-panes");
  await expect(row).toHaveAttribute("data-pane", "files");

  await swipeLeft(page, ".swipe-panes");
  await expect(row).toHaveAttribute("data-pane", "sessions");
  await swipeLeft(page, ".swipe-panes");
  await expect(row).toHaveAttribute("data-pane", "graphs");
  await expect(page.locator('[data-tab="graphs"]')).toHaveAttribute("aria-selected", "true");

  // Graphs is the last pane: a further left swipe does nothing.
  await swipeLeft(page, ".swipe-panes");
  await expect(row).toHaveAttribute("data-pane", "graphs");
});

test("the session reads Files, Session, Graphs and swipes one pane at a time", async ({ page }) => {
  // Past the swipe tutorial, which would cover the panes on a first run.
  await page.evaluate(() => localStorage.setItem("canopy.swipe.onboarded", "1"));
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#session-pane")).toBeVisible();
  expect(await tabOrder(page, ".pane-tabs")).toEqual([
    "pane-tab-files",
    "pane-tab-session",
    "pane-tab-graphs",
    "pane-tab-web",
  ]);
  // The Web tab is in the row but hidden: the smoke session forwards nothing.
  await expect(page.locator("#pane-tab-web")).toBeHidden();

  // The session opens on its Session pane; a right swipe reveals Files.
  await swipeRight(page, "#session-pane-h");
  await expect(page.locator("#files-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();

  // Files is the first pane: a further right swipe stays on it.
  await swipeRight(page, "#files-pane-h");
  await expect(page.locator("#files-pane")).toBeVisible();

  await swipeLeft(page, "#files-pane-h");
  await expect(page.locator("#session-pane")).toBeVisible();
  await swipeLeft(page, "#session-pane-h");
  await expect(page.locator("#graphs-pane")).toBeVisible();

  // Graphs is the last pane: a further left swipe stays on it.
  await swipeLeft(page, "#graphs-pane-h");
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#pane-tab-graphs")).toHaveAttribute("aria-selected", "true");
});
