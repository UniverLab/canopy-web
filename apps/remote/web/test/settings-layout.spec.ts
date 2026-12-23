// SPDX-License-Identifier: Apache-2.0
// The settings layout at a phone size: the gear is a 44px touch target, and
// the settings cards sit apart by the app's section gap, never touching.
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
});

test("the settings gear is at least 44 by 44 px", async ({ page }) => {
  const gear = await page.locator("#settings-open").boundingBox();
  expect(gear).not.toBeNull();
  expect(gear?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(gear?.height ?? 0).toBeGreaterThanOrEqual(44);
});

test("the settings cards are separated by the section gap", async ({ page }) => {
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-view")).toBeVisible();
  const sections = page.locator("#settings-view .settings-section");
  const count = await sections.count();
  expect(count).toBeGreaterThanOrEqual(2);
  const boxes = [];
  for (let i = 0; i < count; i += 1) {
    const box = await sections.nth(i).boundingBox();
    if (box && box.height > 0) {
      boxes.push(box);
    }
  }
  expect(boxes.length).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < boxes.length; i += 1) {
    const prev = boxes[i - 1];
    const next = boxes[i];
    expect(next.y - (prev.y + prev.height)).toBeGreaterThanOrEqual(8);
  }
});
