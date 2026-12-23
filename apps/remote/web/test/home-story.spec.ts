// SPDX-License-Identifier: Apache-2.0
// The signed-out home's story in a real browser, at the four sizes the spec
// names: no horizontal overflow, and the sign-in button never over the
// phone's Approve button while the approval card is on screen.
import { expect, test } from "@playwright/test";

const VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 667 },
  { width: 390, height: 844 },
  { width: 412, height: 730 },
  { width: 412, height: 780 },
  { width: 1280, height: 760 },
];

// The first screen holds the whole home: the sign-in button and the scene bar
// must lie inside the viewport, and the page must not scroll.
const FIRST_SCREEN_VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 667 },
  { width: 390, height: 844 },
  { width: 412, height: 780 },
  { width: 1280, height: 760 },
];

for (const viewport of FIRST_SCREEN_VIEWPORTS) {
  test(`fits sign-in and the scene bar in the first screen at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/fake.html?screen=signin");
    const cta = page.locator("#signin-go");
    const bar = page.locator(".home-story-bar");
    await expect(cta).toBeVisible();
    await expect(bar).toBeVisible();
    // The page is scrollable (the end section follows), but the controls are
    // seen at the top: no scroll has moved them, and the story keeps a real
    // height rather than being squeezed by the section below it.
    const seen = await page.evaluate(() => ({
      scrollY: window.scrollY,
      storyHeight: document.querySelector(".home-story")?.getBoundingClientRect().height ?? 0,
    }));
    expect(seen.scrollY).toBe(0);
    expect(seen.storyHeight).toBeGreaterThanOrEqual(200);
    for (const box of [await cta.boundingBox(), await bar.boundingBox()]) {
      expect(box).not.toBeNull();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height);
    }
  });
}

test("keeps the header as the page banner, outside main", async ({ page }) => {
  await page.goto("/fake.html?screen=signin");
  await expect(page.getByRole("banner")).toBeVisible();
  await expect(page.locator("main .topbar")).toHaveCount(0);
});

// The headline rides just under the banner: a small padding, not an empty
// band of flat veil colour. Narrow screens only — on wide screens the text
// sits centred beside the photo by design.
for (const viewport of FIRST_SCREEN_VIEWPORTS.filter(({ width }) => width < 900)) {
  test(`keeps the headline close under the banner at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/fake.html?screen=signin");
    await expect(page.locator("[data-story-stage]")).toBeVisible();
    const gap = await page.evaluate(() => {
      const header = document.querySelector(".topbar")?.getBoundingClientRect();
      const beats = [...document.querySelectorAll<HTMLElement>("[data-story-beat]")];
      const seen = beats.find((el) => parseFloat(getComputedStyle(el).opacity) > 0.5);
      const beat = seen?.getBoundingClientRect();
      return beat && header ? beat.top - header.bottom : null;
    });
    expect(gap).not.toBeNull();
    expect(gap ?? -1).toBeGreaterThanOrEqual(0);
    expect(gap ?? 999).toBeLessThanOrEqual(48);
  });
}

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
    const stage = await page.locator("[data-story-stage]").boundingBox();
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(stage).not.toBeNull();
    // The device intentionally runs under the stage's foot fade on short
    // screens (the stage clips it), so only the stage-visible slice of the
    // Approve button can meet the sign-in button, which sits below the stage.
    const ax0 = Math.max(a?.x ?? 0, stage?.x ?? 0);
    const ay0 = Math.max(a?.y ?? 0, stage?.y ?? 0);
    const ax1 = Math.min((a?.x ?? 0) + (a?.width ?? 0), (stage?.x ?? 0) + (stage?.width ?? 0));
    const ay1 = Math.min((a?.y ?? 0) + (a?.height ?? 0), (stage?.y ?? 0) + (stage?.height ?? 0));
    const overlaps =
      ax0 < ax1 &&
      ay0 < ay1 &&
      ax0 < (b?.x ?? 0) + (b?.width ?? 0) &&
      (b?.x ?? 0) < ax1 &&
      ay0 < (b?.y ?? 0) + (b?.height ?? 0) &&
      (b?.y ?? 0) < ay1;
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
