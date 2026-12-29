// SPDX-License-Identifier: Apache-2.0
// The computer layout: at 1024 px and wider with a fine pointer the open
// session fills the window — the terminal takes all the width and all the
// height the top row and the control row leave, the page never scrolls
// and the control row stays visible. Covered for the owner and the guest
// at 1280x800 and 1920x1080. On top of that the session view carries a
// 280 px session rail on the left and, in a 1280 px or wider window, a
// 420 px Files/Graphs panel on the right with the terminal still usable.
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

/** The terminal fills the window beside the open 280 px rail. */
function expectFillsBesideRail(geometry: SessionGeometry, railRight: number): void {
  // The pane starts where the rail ends, inside the grid gap.
  expect(geometry.paneLeft).toBeGreaterThan(200);
  expect(Math.abs(geometry.paneLeft - railRight)).toBeLessThanOrEqual(32);
  expect(geometry.winW - geometry.paneRight).toBeLessThanOrEqual(20);
  expect(geometry.paneBottom).toBeLessThanOrEqual(geometry.controlsTop + 1);
  expect(geometry.controlsTop - geometry.paneBottom).toBeLessThanOrEqual(48);
  expect(geometry.winH - geometry.controlsBottom).toBeLessThanOrEqual(24);
  expect(geometry.paneBottom - geometry.paneTop).toBeGreaterThan(geometry.winH / 2);
  expect(geometry.pageScroll).toBeLessThanOrEqual(1);
  expect(geometry.controlsBottom).toBeLessThanOrEqual(geometry.winH + 1);
}

async function railBox(page: Page): Promise<{ left: number; right: number; width: number }> {
  const box = await page.locator("aside.rail").boundingBox();
  if (!box) {
    throw new Error("no box for .rail");
  }
  return { left: box.x, right: box.x + box.width, width: box.width };
}

async function openOwner(page: Page): Promise<void> {
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}

async function openGuest(page: Page, query = "screen=guest"): Promise<void> {
  await page.goto(`/fake.html?${query}`);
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
    expectFillsBesideRail(await sessionGeometry(page, ".session-chrome"), (await railBox(page)).right);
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

  test(`owner rail lists sessions and opens one in place at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // The rail is 280 px wide, grouped as Agents and Terminals.
    const rail = await railBox(page);
    expect(Math.abs(rail.width - 280)).toBeLessThanOrEqual(2);
    await expect(page.locator(".rail .session-group")).toHaveText(["Agents", "Terminals"]);
    // The open session is marked, with the same row the list shows.
    const open = page.locator('.rail-row[aria-current="true"]');
    await expect(open).toHaveAttribute("data-session", "smoke");
    await expect(open.locator(".session-name")).toHaveText("smoke");
    // New session and a way home ride the owner's column.
    await expect(page.locator("#rail-new")).toBeVisible();
    await expect(page.locator(".rail [data-rail-home]")).toBeVisible();
    // A row opens that session in the same view: the view stays mounted
    // while the title converges on the new session.
    await page.locator('.rail-row[data-session="shell"]').click();
    await expect(page.locator("main.session-view")).toBeVisible();
    await expect(page.locator(".session-title")).toHaveText("shell");
    await expect(page.locator('.rail-row[aria-current="true"]')).toHaveAttribute("data-session", "shell");
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner rail collapses and the choice sticks at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    const toggle = page.locator(".rail-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("main.session-view")).not.toHaveClass(/rail-collapsed/);
    // Collapse: the rows go, the terminal takes the width, and the
    // choice is remembered per browser.
    await page.evaluate(() => window.__fake.clearSent());
    await toggle.click();
    await expect(page.locator("main.session-view")).toHaveClass(/rail-collapsed/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".rail-row")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed"))).toBe("1");
    expectFillsWindow(await sessionGeometry(page, ".session-chrome"));
    // The width change refits the terminal: a tap re-asserts the wider
    // grid, and the terminal stays usable.
    await page.locator("#term-pane").click();
    await expect
      .poll(() => page.evaluate(() => window.__fake.sent() as { t: string }[]))
      .toContainEqual(expect.objectContaining({ t: "resize" }));
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Expand again: the rows return and the choice sticks.
    await toggle.click();
    await expect(page.locator("main.session-view")).not.toHaveClass(/rail-collapsed/);
    await expect(page.locator(".rail-row")).not.toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed"))).toBe("0");
    expectFillsBesideRail(await sessionGeometry(page, ".session-chrome"), (await railBox(page)).right);
  });

  test(`owner panel docks beside the terminal at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // Graphs opens in the right panel: 420 px wide with the terminal
    // still visible and usable beside it.
    await page.locator("#pane-tab-graphs").click();
    const panel = page.locator("#side-panel");
    await expect(panel).toBeVisible();
    // Opening moves the focus into the panel; closing hands it back.
    await expect(panel.locator("#side-panel-close")).toBeFocused();
    const panelBox = await panel.boundingBox();
    if (!panelBox) {
      throw new Error("no box for #side-panel");
    }
    expect(Math.abs(panelBox.width - 420)).toBeLessThanOrEqual(2);
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    const geometry = await sessionGeometry(page, ".session-chrome");
    expect(geometry.paneRight).toBeLessThanOrEqual(panelBox.x + 32);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Its button closes it again, with the focus back on that button.
    await page.locator("#pane-tab-graphs").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#pane-tab-graphs")).toBeFocused();
    expectFillsBesideRail(await sessionGeometry(page, ".session-chrome"), (await railBox(page)).right);
    // Files replaces it in the same panel.
    await page.locator("#pane-tab-files").click();
    await expect(panel).toBeVisible();
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(panel.locator("#side-panel-close")).toBeFocused();
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Opening Graphs replaces Files.
    await page.locator("#pane-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    // The panel's own close button closes it and returns the focus.
    await panel.locator("#side-panel-close").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#pane-tab-graphs")).toBeFocused();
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

  test(`guest rail starts collapsed for one shared session at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openGuest(page);
    // One shared session: the column starts collapsed.
    await expect(page.locator("main.session-view")).toHaveClass(/rail-collapsed/);
    await expect(page.locator(".rail .rail-row")).toHaveCount(0);
    // Expanding shows the shared sessions only, with no way to spawn.
    await page.locator(".rail-toggle").click();
    await expect(page.locator("main.session-view")).not.toHaveClass(/rail-collapsed/);
    await expect(page.locator('.rail-row[aria-current="true"]')).toHaveAttribute("data-session", "smoke");
    await expect(page.locator("#rail-new")).toHaveCount(0);
    await expect(page.locator(".rail [data-rail-home]")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed.guest"))).toBe("0");
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });
}

test("guest rail opens with several shared sessions", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openGuest(page, "screen=guest&grant=smoke,shell");
  // More than one shared: the column starts open, grouped as the list.
  await expect(page.locator("main.session-view")).not.toHaveClass(/rail-collapsed/);
  await expect(page.locator(".rail .session-group")).toHaveText(["Agents", "Terminals"]);
  await page.locator('.rail-row[data-session="shell"]').click();
  await expect(page.locator(".session-bar .session-title")).toHaveText("shell");
  await expect(page.locator('.rail-row[aria-current="true"]')).toHaveAttribute("data-session", "shell");
});

test("owner session tab closes the side panel", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openOwner(page);
  await page.locator("#pane-tab-files").click();
  await expect(page.locator("#side-panel")).toBeVisible();
  // The pane routing already sits on session while the panel is open, so
  // the Session tab closes the panel rather than switching panes.
  await page.locator("#pane-tab-session").click();
  await expect(page.locator("#side-panel")).toBeHidden();
  await expect(page.locator("#pane-tab-session")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#pane-tab-session")).toBeFocused();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
});

test("owner panel covers the terminal in a narrower window", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await openOwner(page);
  // The rail still rides along below 1280 px.
  const rail = await railBox(page);
  expect(Math.abs(rail.width - 280)).toBeLessThanOrEqual(2);
  // The panel covers the terminal instead of docking beside it.
  await page.locator("#pane-tab-graphs").click();
  const panel = page.locator("#side-panel");
  await expect(panel).toBeVisible();
  const panelBox = await panel.boundingBox();
  const paneBox = await page.locator(".term-pane").boundingBox();
  if (!panelBox || !paneBox) {
    throw new Error("no box for panel or pane");
  }
  expect(panelBox.width).toBeLessThanOrEqual(420);
  expect(panelBox.x).toBeGreaterThanOrEqual(paneBox.x - 1);
  expect(panelBox.x + panelBox.width).toBeGreaterThanOrEqual(paneBox.x + paneBox.width - 32);
  await panel.locator("#side-panel-close").click();
  await expect(panel).toBeHidden();
});
