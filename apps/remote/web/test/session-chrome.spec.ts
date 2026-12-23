// SPDX-License-Identifier: Apache-2.0
// The session view is full screen at 390x844: while a session is open the
// topbar and the footer stay out of the DOM and the conversation takes the
// viewport. The hamburger at the session view's top-left opens the session
// menu, and its Home entry returns to the host's session list, where the
// chrome is back.
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async ({ page }) => {
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
});

test("hides the header and footer on a session, shows them again on Home", async ({ page }) => {
  await expect(page.locator(".topbar")).toBeVisible();
  await expect(page.locator("#app > footer.look-colophon")).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
  // Full screen: neither the header nor the footer renders in a session.
  await expect(page.locator(".topbar")).toHaveCount(0);
  await expect(page.locator("#app > footer.look-colophon")).toHaveCount(0);
  // The hamburger sits at the top-left with a 44 px touch target.
  const menu = page.locator("#session-menu");
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  const bar = await page.locator(".session-chrome").boundingBox();
  expect(box && bar ? box.x - bar.x : 99).toBeLessThanOrEqual(16);
  // It opens the side sheet with this session marked current.
  await menu.click();
  await expect(page.locator('[data-sheet="session-menu"]')).toBeVisible();
  await expect(page.locator('[data-session="smoke"]')).toHaveAttribute("aria-current", "true");
  // Home returns to the sessions list with the chrome back.
  await page.locator("#session-menu-home").click();
  await expect(page.locator("main.sessions")).toBeVisible();
  await expect(page.locator(".topbar")).toBeVisible();
  await expect(page.locator("#app > footer.look-colophon")).toBeVisible();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
});

test("Escape closes the menu and returns focus to the hamburger", async ({ page }) => {
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
  await page.locator("#session-menu").click();
  await expect(page.locator('[data-sheet="session-menu"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-sheet="session-menu"]')).toHaveCount(0);
  await expect(page.locator("#session-menu")).toBeFocused();
});
