// SPDX-License-Identifier: Apache-2.0
// The signed-out home's story in a real browser, at the four sizes the spec
// names: no horizontal overflow, and the sign-in button never over the
// phone's Approve button while the approval card is on screen.
import { expect, test } from "@playwright/test";

const VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 412, height: 730 },
  { width: 412, height: 780 },
  { width: 1280, height: 760 },
];

for (const viewport of VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`has no horizontal overflow at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/fake.html?screen=signin");
    await expect(page.locator("[data-story-stage]")).toBeVisible();
    const overflow = await page.evaluate(() => {
      const el = document.scrollingElement ?? document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test(`keeps sign-in off the phone's Approve button at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/fake.html?screen=signin");
    // Scene 2 ("An agent needs you.") seeks to the approval card and holds it.
    await page.locator('[data-story-segment="2"]').click();
    const approve = page.locator(".home-story-ask i").first();
    await expect(approve).toBeVisible();
    const cta = page.locator("#signin-go");
    await expect(cta).toBeVisible();
    const a = await approve.boundingBox();
    const b = await cta.boundingBox();
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const overlaps =
      (a?.x ?? 0) < (b?.x ?? 0) + (b?.width ?? 0) &&
      (b?.x ?? 0) < (a?.x ?? 0) + (a?.width ?? 0) &&
      (a?.y ?? 0) < (b?.y ?? 0) + (b?.height ?? 0) &&
      (b?.y ?? 0) < (a?.y ?? 0) + (a?.height ?? 0);
    expect(overlaps).toBe(false);
  });
}

test("shows each scene as a still image in the bar under reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/fake.html?screen=signin");
  const stills = page.locator(".home-story-segment .home-story-still");
  await expect(stills).toHaveCount(6);
  await expect(stills.first()).toBeVisible();
  await expect(page.locator(".home-story-segment i").first()).toBeHidden();
});
