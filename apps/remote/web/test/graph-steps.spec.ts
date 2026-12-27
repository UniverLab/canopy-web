// SPDX-License-Identifier: Apache-2.0
// The Graphs tab against the fake host with the step-bar rows (?steps=on):
// the bar draws one segment per step at 360 px with its accessible name;
// a reload paints the last visit's rows while the list is held back; and a
// graph whose reply is held shows its header and last drawing, "Updating…"
// until the reply is released.
import { expect, test } from "@playwright/test";

test("draws the step bar with its accessible name at 360 px", async ({ page }) => {
  await page.goto("/fake.html?steps=on");
  await page.locator('[data-tab="graphs"]').click();
  const bar = page.locator('.graph-row:has-text("step-bar-sketch") .step-bar');
  await expect(bar).toHaveAttribute("role", "img");
  await expect(bar).toHaveAttribute("aria-label", "3 of 6 steps done, step 4 running");
  const segments = bar.locator(".step-seg");
  await expect(segments).toHaveCount(6);
  for (const segment of await segments.all()) {
    const box = await segment.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(4);
  }
});

test("a reload paints the last visit's rows while the list is held back", async ({ page }) => {
  await page.goto("/fake.html?steps=on");
  await page.locator('[data-tab="graphs"]').click();
  await expect(page.locator(".graph-row")).toHaveCount(7);
  await page.reload();
  await page.evaluate(() => window.__fake.graphHold?.("list", true));
  await page.locator('[data-tab="graphs"]').click();
  // The stored list paints before the host answers, with the sync dot pulsing.
  await expect(page.locator(".graph-row")).toHaveCount(7);
  await expect(page.locator(".sync-dot")).toHaveClass(/is-pulsing/);
  await page.evaluate(() => window.__fake.graphRelease?.());
  await expect(page.locator(".graph-row")).toHaveCount(7);
});

test("a held graph reply shows the header and last drawing with Updating…", async ({ page }) => {
  await page.goto("/fake.html?steps=on");
  await page.locator('[data-tab="graphs"]').click();
  await page.locator('.graph-row[data-graph="g-builder"]').click();
  await expect(page.locator("#graph-stage svg")).toBeVisible();
  await page.locator("#graph-back").click();
  await page.reload();
  await page.evaluate(() => window.__fake.graphHold?.("graph", true));
  await page.locator('[data-tab="graphs"]').click();
  await page.locator('.graph-row[data-graph="g-builder"]').click();
  await expect(page.locator(".graph-title")).toHaveText("canopy-builder");
  await expect(page.locator("#graph-updating")).toBeVisible();
  await expect(page.locator("#graph-stage svg")).toBeVisible();
  await page.evaluate(() => window.__fake.graphRelease?.());
  await expect(page.locator("#graph-updating")).toBeHidden();
});
