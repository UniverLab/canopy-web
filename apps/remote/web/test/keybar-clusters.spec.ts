// SPDX-License-Identifier: Apache-2.0
// The phone key bar's two clusters at 390x844 against the fake host: the
// bar screenshots, every key keeps a 44 px touch target, the page never
// scrolls sideways outside the terminal pane, and a watch-only guest sees
// no key bar.
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
});

async function ownerOpen(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/fake.html");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane")).toBeVisible();
  if (!(await page.locator("#keybar").isVisible())) {
    await page.locator("#term-keys").click();
  }
  await expect(page.locator("#keybar")).toBeVisible();
}

test("keybar clusters fit 390px with 44px targets", async ({ page }, testInfo) => {
  await ownerOpen(page);
  const bar = page.locator("#keybar");
  await bar.scrollIntoViewIfNeeded();
  await expect(bar).toBeVisible();
  await bar.screenshot({ path: testInfo.outputPath("keybar-clusters.png") });

  // The left editing cluster lands before the right arrow block.
  const clusterClasses = await page.evaluate(() =>
    [...document.querySelector("#keybar")?.children ?? []].map((el) => el.className),
  );
  expect(clusterClasses).toEqual(["kc-left", "kc-right"]);
  const leftKeys = await page.evaluate(() =>
    [...document.querySelectorAll("#keybar .kc-left .key")].map(
      (el) => el.getAttribute("data-key"),
    ),
  );
  expect(leftKeys).toEqual(["esc", "tab", "shift", "ctrl"]);
  const rightKeys = await page.evaluate(() =>
    [...document.querySelectorAll("#keybar .kc-right .key")].map(
      (el) => el.getAttribute("data-key"),
    ),
  );
  expect(rightKeys).toEqual(["up", "left", "down", "right", "backspace", "enter", "paste"]);

  // Every key keeps its 44 px touch target.
  const boxes = await bar.locator(".key").evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { key: el.getAttribute("data-key"), width: box.width, height: box.height };
    }),
  );
  expect(boxes).toHaveLength(11);
  for (const box of boxes) {
    expect(box.width, `${box.key} width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${box.key} height`).toBeGreaterThanOrEqual(44);
  }

  // No horizontal page scroll outside the terminal pane.
  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(pageOverflow).toBeLessThanOrEqual(1);
  const scrollWidth = await page.evaluate(() => document.scrollingElement?.scrollWidth ?? 0);
  expect(scrollWidth).toBeLessThanOrEqual(390);
});

test("a watch-only guest sees no key bar", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect(page.locator("#keybar")).toBeVisible();
  // The hub answers a refusal naming the live session: watch-only from
  // here on, the key bar gone.
  await page.evaluate(() =>
    window.__fake.notifyBad({ t: "error", code: "forbidden", id: "smoke" }),
  );
  await expect(page.locator("#keybar")).toBeHidden();
  await expect(page.locator("#keybar[hidden]")).toHaveCount(1);
});
