// SPDX-License-Identifier: Apache-2.0
// The sessions home starts with New session and the session list: the
// connected computer's card moved to the settings view, so the home carries
// no card and no notification row. The home keeps no sideways scroll and
// the dark contrast under a light OS preference.
import { expect, test } from "@playwright/test";

async function horizontalOverflow(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
}

for (const viewport of [
  { label: "390x844", width: 390, height: 844 },
  { label: "1280x800", width: 1280, height: 800 },
] as const) {
  test(`the home starts with the session list and no computer card at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    if (viewport.width >= 1024) {
      // Computer Overview shows graphs only; sessions stay in the side column.
      await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
      await expect(page.locator("#home-pane-overview #session-list")).toHaveCount(0);
    } else {
      await expect(page.locator('[data-session="smoke"]')).toBeVisible();
      await expect(page.locator("#session-list")).toBeVisible();
    }
    // Gone from the home: the card, the notification row, the install banner.
    await expect(page.locator("#host-status")).toHaveCount(0);
    await expect(page.locator(".push-row")).toHaveCount(0);
    await expect(page.locator(".install-banner")).toHaveCount(0);
    // The connected computer's state is in the settings view instead.
    await page.locator("#settings-open").click();
    await expect(page.locator("#settings-view")).toBeVisible();
    await expect(page.locator(".settings-name")).toContainText("smoke host");
    await expect(page.locator(".settings-state")).toContainText("online");
    await expect(page.locator(".settings-signin")).toContainText("sign-in lasts 30 days");
    await expect(page.locator(".settings-version")).toContainText("Remote app v");
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    // Back closes settings and returns to the session list; the computer
    // layout has no back arrow, so the logo goes Overview instead.
    if (await page.locator("#settings-back").isVisible()) {
      await page.locator("#settings-back").click();
    } else {
      await page.locator("#brand-home").click();
    }
    if (viewport.width >= 1024) {
      await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    } else {
      await expect(page.locator("#session-list")).toBeVisible();
    }
  });

  test(`keeps the dark home contrast under a light scheme at ${viewport.label}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // The app is dark-only: a light OS preference must not wash the home.
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/fake.html");
    if (viewport.width >= 1024) {
      await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    } else {
      await expect(page.locator("#session-list")).toBeVisible();
    }
    // Body text on the home background clears the 7:1 floor.
    const contrast = await page.evaluate((): number => {
      const channels = (color: string): [number, number, number] => {
        const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
        return [r, g, b];
      };
      const linear = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (color: string): number => {
        const [r, g, b] = channels(color);
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      };
      const style = getComputedStyle(document.body);
      const hi = Math.max(luminance(style.backgroundColor), luminance(style.color));
      const lo = Math.min(luminance(style.backgroundColor), luminance(style.color));
      return (hi + 0.05) / (lo + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(7);
    const shot = await page.screenshot({
      path: testInfo.outputPath(`home-${viewport.label}.png`),
    });
    await testInfo.attach(`home-${viewport.label}`, { body: shot, contentType: "image/png" });
  });
}
