// SPDX-License-Identifier: Apache-2.0
// The computer layout: at 1024 px and wider with a fine pointer the open
// session fills the window — the terminal takes all the width and all the
// height the top row and the control row leave, the page never scrolls
// and the control row stays visible. Covered for the owner and the guest
// at 1280x800 and 1920x1080.
import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1920x1080", width: 1920, height: 1080 },
] as const;

async function terminalText(page: Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

interface SessionGeometry {
  winW: number;
  winH: number;
  paneLeft: number;
  paneRight: number;
  paneTop: number;
  paneBottom: number;
  topH: number;
  controlsTop: number;
  controlsBottom: number;
  pageScroll: number;
}

async function sessionGeometry(page: Page, topSelector: string): Promise<SessionGeometry> {
  return page.evaluate((selector: string) => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const controls = document.querySelector(".term-controls") as HTMLElement;
    const top = document.querySelector(selector) as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    const paneBox = pane.getBoundingClientRect();
    const controlsBox = controls.getBoundingClientRect();
    const topBox = top.getBoundingClientRect();
    return {
      winW: window.innerWidth,
      winH: window.innerHeight,
      paneLeft: paneBox.left,
      paneRight: paneBox.right,
      paneTop: paneBox.top,
      paneBottom: paneBox.bottom,
      topH: topBox.height,
      controlsTop: controlsBox.top,
      controlsBottom: controlsBox.bottom,
      pageScroll: doc.scrollHeight - doc.clientHeight,
    };
  }, topSelector);
}

/** The terminal spans the window's width and the leftover height. */
function expectFillsWindow(geometry: SessionGeometry): void {
  // The window width, inside the main's 1 rem padding each side.
  expect(geometry.paneLeft).toBeLessThanOrEqual(20);
  expect(geometry.winW - geometry.paneRight).toBeLessThanOrEqual(20);
  // The window height left by the top row and the control row: the pane
  // ends where the controls begin, inside gaps and padding.
  expect(geometry.paneBottom).toBeLessThanOrEqual(geometry.controlsTop + 1);
  expect(geometry.controlsTop - geometry.paneBottom).toBeLessThanOrEqual(48);
  expect(geometry.winH - geometry.controlsBottom).toBeLessThanOrEqual(24);
  // The pane is most of the window, not the phone's 40 dvh card.
  expect(geometry.paneBottom - geometry.paneTop).toBeGreaterThan(geometry.winH / 2);
  // The page never scrolls and the control row stays on screen.
  expect(geometry.pageScroll).toBeLessThanOrEqual(1);
  expect(geometry.controlsBottom).toBeLessThanOrEqual(geometry.winH + 1);
}

async function openOwner(page: Page): Promise<void> {
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}

async function openGuest(page: Page): Promise<void> {
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}

for (const viewport of VIEWPORTS) {
  test(`owner session fills the window at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // One top row outside the header: the session chrome, no topbar.
    await expect(page.locator(".session-chrome")).toBeVisible();
    await expect(page.locator(".topbar")).toHaveCount(0);
    expectFillsWindow(await sessionGeometry(page, ".session-chrome"));
    // The control row is on screen with the key bar hidden behind Keys.
    await expect(page.locator(".term-controls")).toBeVisible();
    await expect(page.locator("#keybar")).toBeHidden();
    await expect(page.locator("#term-keys")).toHaveAttribute("aria-pressed", "false");
    // Keys shows the bar and remembers apart from the phone's choice.
    await page.locator("#term-keys").click();
    await expect(page.locator("#keybar")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar.desktop"))).toBe("1");
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar"))).toBeNull();
    // The terminal keeps the keyboard focus, and gets it back after a
    // control that opens nothing.
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as Element | null)?.className ?? ""))
      .toContain("xterm-helper-textarea");
    await page.locator("#term-zoom-in").click();
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as Element | null)?.className ?? ""))
      .toContain("xterm-helper-textarea");
  });

  test(`guest session fills the window at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openGuest(page);
    // One top row: back, name, state and settings; brand and footer out.
    await expect(page.locator(".session-bar")).toBeVisible();
    await expect(page.locator("#session-back")).toBeVisible();
    await expect(page.locator(".session-bar .session-title")).toHaveText("smoke");
    await expect
      .poll(() => page.evaluate(() => document.querySelector("#guest-conn")?.textContent ?? ""))
      .toContain("Connected");
    await expect(page.locator("#guest-settings")).toBeVisible();
    await expect(page.locator(".topbar")).toBeHidden();
    await expect(page.locator("#brand-home")).toBeHidden();
    await expect(page.locator("footer.look-colophon")).toBeHidden();
    expectFillsWindow(await sessionGeometry(page, ".session-bar"));
    await expect(page.locator(".term-controls")).toBeVisible();
    await expect(page.locator("#keybar")).toBeHidden();
    // A guest never sends a size, even when the window changes: the grid
    // stays the host's.
    await page.evaluate(() => window.__fake.clearSent());
    await page.setViewportSize({ width: viewport.width + 40, height: viewport.height });
    await page.waitForTimeout(400);
    const sent = await page.evaluate(() => window.__fake.sent() as { t: string }[]);
    expect(sent.filter((frame) => frame.t === "resize" || frame.t === "resize_release")).toEqual([]);
    // Keys shows the bar and remembers apart from the phone's choice.
    await page.locator("#term-keys").click();
    await expect(page.locator("#keybar")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar.desktop"))).toBe("1");
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar"))).toBeNull();
  });
}
