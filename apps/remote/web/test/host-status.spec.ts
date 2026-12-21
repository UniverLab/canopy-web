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
}
