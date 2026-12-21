// SPDX-License-Identifier: Apache-2.0
// Playwright verification for the four-act logged-out theatrical product home
// at mobile (390x844) and desktop (1440x900): zero horizontal overflow, visible
// Act I-IV scenes and imagery, and working interactive demo triggers.

import { expect, test } from "@playwright/test";

for (const viewport of [
  { label: "390x844", width: 390, height: 844 },
  { label: "1440x900", width: 1440, height: 900 },
] as const) {
  test(`logged-out home renders four acts without overflow at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html?screen=signin");

    await expect(page.locator("main.signin.home-stage")).toBeVisible();
    await expect(page.locator(".home-act-1")).toBeVisible();
    await expect(page.locator(".home-act-2")).toBeVisible();
    await expect(page.locator(".home-act-3")).toBeVisible();
    await expect(page.locator(".home-act-4")).toBeVisible();
    await expect(page.locator("#signin-go")).toBeVisible();
    await expect(page.locator("[data-signin-go]")).toBeVisible();
    await expect(page.locator("footer.look-colophon")).toBeVisible();

    const overflow = await page.evaluate(() => {
      const el = document.scrollingElement ?? document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);

    // Act I: Sessions interactive demo
    await page.locator('[data-sessions-run="tests"]').click();
    await expect(page.locator("[data-sessions-log]")).toContainText("Test Files  1 passed (1)");

    // Act II: Graphs node interaction
    await page.locator('[data-graph-node="verify"]').click();
    await expect(page.locator("[data-graph-caption]")).toContainText("12 checks green");

    // Act III: Shelf preview and Push gate interaction
    await page.locator('[data-shelf-file="08-remote-mcp.spec.md"]').click();
    await expect(page.locator("[data-shelf-preview] .viewer-md h1")).toHaveText("Remote MCP Spec");
    await page.locator('[data-push-action="approve"]').click();
    await expect(page.locator("[data-push-status]")).toHaveText("Approved");

    // Ensure all four assets loaded cleanly.
    const brokenImages = await page.evaluate(() => {
      return [...document.querySelectorAll<HTMLImageElement>("main.signin.home-stage img")]
        .filter((img) => img.complete && img.naturalWidth === 0)
        .map((img) => img.getAttribute("src"));
    });
    expect(brokenImages).toEqual([]);
  });
}
