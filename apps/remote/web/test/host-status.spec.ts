// SPDX-License-Identifier: Apache-2.0
// The sessions home's status/config card: the connected host and its state,
// the sign-in hint and the app version sit above the session list — one
// compact card at phone and desktop widths, with no sideways scroll.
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
  test(`shows the host status above the session list at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    const section = page.locator("#host-status");
    await expect(section).toBeVisible();
    await expect(section).toContainText("smoke host");
    await expect(section).toContainText("online");
    await expect(section).toContainText("sign-in lasts 30 days");
    await expect(section).toContainText("Remote app v");
    // Above the session list, compact — three rows max on a phone.
    const order = await page.evaluate(() => {
      const card = document.querySelector("#host-status")?.getBoundingClientRect();
      const list = document.querySelector("#session-list")?.getBoundingClientRect();
      return {
        cardBottom: card?.bottom ?? -1,
        listTop: list?.top ?? -1,
        cardHeight: (card?.bottom ?? 0) - (card?.top ?? 0),
      };
    });
    expect(order.cardBottom).toBeLessThanOrEqual(order.listTop + 1);
    expect(order.cardHeight).toBeLessThan(260);
    // Tapping the host row keeps the session list up, never a connection.
    await section.locator("#host-status-open").click();
    await expect(page.locator("#session-list")).toBeVisible();
    expect(page.url()).toContain("/fake.html");
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test(`keeps the dark home contrast under a light scheme at ${viewport.label}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // The app is dark-only: a light OS preference must not wash the home.
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/fake.html");
    await expect(page.locator("#host-status")).toBeVisible();
    await expect(page.locator("#session-list")).toBeVisible();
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
