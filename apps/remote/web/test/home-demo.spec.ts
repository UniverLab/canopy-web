// SPDX-License-Identifier: Apache-2.0
// Playwright verification for the four-act logged-out theatrical product home
// across phone, tablet, and desktop widths: zero horizontal overflow, whole
// one-line headline and sober primary sign-in above the fold, sample terminal
// strictly inside the drawn CRT glass screen on wide desktops (stacked below
// the artwork on narrower widths), and working interactive demo triggers.

import { expect, test } from "@playwright/test";

// Measured glowing CRT glass bounds inside hero-terminal-stage.webp (1344x756).
const CRT_SCREEN = {
  left: 0.58,
  right: 0.73,
  top: 0.39,
  bottom: 0.61,
};

for (const viewport of [
  { label: "390x844", width: 390, height: 844 },
  { label: "768x1024", width: 768, height: 1024 },
  { label: "1024x768", width: 1024, height: 768 },
  { label: "1280x720", width: 1280, height: 720 },
  { label: "1366x800", width: 1366, height: 800 },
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

    const heroBox = await page.locator(".home-act1-img").boundingBox();
    expect(heroBox).not.toBeNull();

    // Headline is whole, on one line, and fully visible without scrolling.
    const headline = page.locator("h1.home-title");
    await expect(headline).toBeVisible();
    await expect(headline).toContainText("Canopy remote");
    const headlineMetrics = await headline.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      return {
        top: box.top,
        bottom: box.bottom,
        right: box.right,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        lines: range.getClientRects().length,
      };
    });
    expect(headlineMetrics.top).toBeGreaterThanOrEqual(0);
    expect(headlineMetrics.bottom).toBeLessThanOrEqual(viewport.height);
    expect(headlineMetrics.lines).toBe(1);
    expect(headlineMetrics.scrollWidth).toBeLessThanOrEqual(headlineMetrics.clientWidth + 1);
    if (viewport.width >= 768) {
      expect(headlineMetrics.right).toBeLessThanOrEqual(heroBox!.x + heroBox!.width * 0.548 + 1);
    }

    // #signin-go is fully visible without scrolling, first in actions, and
    // styled as a sober bordered box distinct from the Explore underline link.
    const signin = page.locator("#signin-go");
    const signinBox = await signin.boundingBox();
    expect(signinBox).not.toBeNull();
    expect(signinBox!.y).toBeGreaterThanOrEqual(0);
    expect(signinBox!.y + signinBox!.height).toBeLessThanOrEqual(viewport.height);
    const actionStyles = await page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>("#signin-go");
      const link = document.querySelector<HTMLElement>(".home-act1-actions a.home-action");
      const bs = btn ? getComputedStyle(btn) : null;
      const ls = link ? getComputedStyle(link) : null;
      return {
        firstIsSignin: document.querySelector(".home-act1-actions .home-action") === btn,
        btnBg: bs?.backgroundColor ?? "",
        btnBorderTop: bs ? parseFloat(bs.borderTopWidth) : 0,
        btnDecoration: bs?.textDecorationLine ?? "",
        linkBg: ls?.backgroundColor ?? "",
        linkBorderTop: ls ? parseFloat(ls.borderTopWidth) : 0,
        linkDecoration: ls?.textDecorationLine ?? "",
      };
    });
    expect(actionStyles.firstIsSignin).toBe(true);
    expect(actionStyles.btnBg).not.toBe("rgba(0, 0, 0, 0)");
    expect(actionStyles.btnBg).not.toBe("rgb(63, 184, 176)");
    expect(actionStyles.btnBorderTop).toBeGreaterThanOrEqual(1);
    expect(actionStyles.btnDecoration).toBe("none");
    expect(actionStyles.linkBg).toBe("rgba(0, 0, 0, 0)");
    expect(actionStyles.linkBorderTop).toBe(0);
    expect(actionStyles.linkDecoration).toContain("underline");

    // The sample terminal stays strictly inside the drawn CRT glass screen on
    // wide desktops (>= 1280px); below 1280px it stacks cleanly below the hero
    // image in normal flow without spilling across it or past the viewport.
    const overlay = page.locator("#home-sessions-demo");
    const overlayBox = await overlay.boundingBox();
    expect(overlayBox).not.toBeNull();
    const overlayPos = await overlay.evaluate((el) => getComputedStyle(el).position);
    if (viewport.width >= 1280) {
      expect(overlayPos).toBe("absolute");
      expect(overlayBox!.x).toBeGreaterThanOrEqual(heroBox!.x + heroBox!.width * CRT_SCREEN.left - 1);
      expect(overlayBox!.x + overlayBox!.width).toBeLessThanOrEqual(heroBox!.x + heroBox!.width * CRT_SCREEN.right + 1);
      expect(overlayBox!.y).toBeGreaterThanOrEqual(heroBox!.y + heroBox!.height * CRT_SCREEN.top - 1);
      expect(overlayBox!.y + overlayBox!.height).toBeLessThanOrEqual(heroBox!.y + heroBox!.height * CRT_SCREEN.bottom + 1);
      const childSpill = await overlay.evaluate((el) => {
        const outer = el.getBoundingClientRect();
        return [...el.querySelectorAll("button")].some((btn) => {
          const r = btn.getBoundingClientRect();
          return r.left < outer.left - 1 || r.right > outer.right + 1 || r.top < outer.top - 1 || r.bottom > outer.bottom + 1;
        });
      });
      expect(childSpill).toBe(false);
    } else {
      expect(overlayPos).not.toBe("absolute");
      expect(overlayBox!.x).toBeGreaterThanOrEqual(-1);
      expect(overlayBox!.x + overlayBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(overlayBox!.y).toBeGreaterThanOrEqual(heroBox!.y + heroBox!.height - 1);
    }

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
