// SPDX-License-Identifier: Apache-2.0
// Shared Playwright helpers for the computer session specs: opening the
// owner and guest sessions, measuring the terminal geometry, and reading
// the topbar and the session bar.
import { expect, type Page } from "@playwright/test";

export const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1716x900", width: 1716, height: 900 },
  { label: "2560x1080", width: 2560, height: 1080 },
] as const;

export async function terminalText(page: Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

export interface SessionGeometry {
  winW: number;
  winH: number;
  paneLeft: number;
  paneRight: number;
  paneTop: number;
  paneBottom: number;
  topH: number;
  pageScroll: number;
}

export async function sessionGeometry(page: Page, topSelector: string): Promise<SessionGeometry> {
  return page.evaluate((selector: string) => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const top = document.querySelector(selector) as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    const paneBox = pane.getBoundingClientRect();
    const topBox = top.getBoundingClientRect();
    return {
      winW: window.innerWidth,
      winH: window.innerHeight,
      paneLeft: paneBox.left,
      paneRight: paneBox.right,
      paneTop: paneBox.top,
      paneBottom: paneBox.bottom,
      topH: topBox.height,
      pageScroll: doc.scrollHeight - doc.clientHeight,
    };
  }, topSelector);
}

/** The terminal takes the window's width and the height the topbar leaves. */
export function expectFillsWindow(geometry: SessionGeometry): void {
  // The window width, inside the main's 1 rem padding each side.
  expect(geometry.paneLeft).toBeLessThanOrEqual(20);
  expect(geometry.winW - geometry.paneRight).toBeLessThanOrEqual(20);
  // No bottom bar: the pane ends at the window's bottom edge.
  expect(geometry.winH - geometry.paneBottom).toBeLessThanOrEqual(24);
  // The pane is most of the window, not the phone's 40 dvh card.
  expect(geometry.paneBottom - geometry.paneTop).toBeGreaterThan(geometry.winH / 2);
  // The page never scrolls.
  expect(geometry.pageScroll).toBeLessThanOrEqual(1);
}

/** The terminal fills the window beside the open 280 px rail. */
export function expectFillsBesideRail(geometry: SessionGeometry, railRight: number): void {
  // The pane starts where the rail ends, inside the grid gap.
  expect(geometry.paneLeft).toBeGreaterThan(200);
  expect(Math.abs(geometry.paneLeft - railRight)).toBeLessThanOrEqual(32);
  expect(geometry.winW - geometry.paneRight).toBeLessThanOrEqual(20);
  expect(geometry.winH - geometry.paneBottom).toBeLessThanOrEqual(24);
  expect(geometry.paneBottom - geometry.paneTop).toBeGreaterThan(geometry.winH / 2);
  expect(geometry.pageScroll).toBeLessThanOrEqual(1);
}

/** The bottom bar is gone: every control rides the topbar as icons. */
export async function expectTopbarTools(page: Page, bar: string): Promise<void> {
  await expect(page.locator(".term-controls")).toBeHidden();
  const tools = page.locator(`${bar} .desktop-tools`);
  await expect(tools).toBeVisible();
  for (const id of ["term-zoom-out", "term-zoom-in", "term-keys", "term-copy", "term-paste"]) {
    const button = tools.locator(`#${id}`);
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("title", /.+/);
  }
  // The rest ride the bar too whenever they exist: Attach, Quick,
  // Builder, dictate and fullscreen keep their wiring up here.
  for (const id of ["term-attach", "term-quickinput", "term-builder", "term-dictate", "term-fullscreen"]) {
    if ((await page.locator(`#${id}`).count()) > 0) {
      await expect(tools.locator(`#${id}`)).toHaveCount(1);
    }
  }
  // Nothing stays behind: the hidden bottom row keeps no buttons at all.
  await expect(page.locator(".term-controls button")).toHaveCount(0);
  // The tools are borderless icons: the text labels stay for readers only.
  await expect(tools.locator("#term-keys span")).toBeHidden();
  // The terminal reaches the edges of its area: square, no frame.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".term-pane") as HTMLElement).borderRadius)).toBe(
    "0px",
  );
  // The bar buttons are borderless icons the same size as the tools:
  // menu, back and both closes wear no box and a 16 px glyph. A guest
  // carries no menu or close, so only the buttons on the bar count.
  for (const id of ["session-menu", "session-back", "session-close"]) {
    const button = page.locator(`.session-chrome #${id}, .session-bar #${id}`);
    if ((await button.count()) === 0) {
      continue;
    }
    const box = await button.evaluate((el) => {
      const style = getComputedStyle(el);
      const svg = el.querySelector("svg");
      const glyph = svg ? svg.getBoundingClientRect() : { width: 0, height: 0 };
      return {
        border: style.borderTopWidth,
        background: style.backgroundColor,
        glyphW: glyph.width,
        glyphH: glyph.height,
      };
    });
    expect(box.border).toBe("0px");
    expect(box.background).toBe("rgba(0, 0, 0, 0)");
    expect(box.glyphW).toBeLessThanOrEqual(17);
    expect(box.glyphH).toBeLessThanOrEqual(17);
  }
  // One sans interface face, JetBrains Mono for technical text: the
  // phone's serif never shows in the computer layout.
  const faces = await page.evaluate(() => ({
    body: getComputedStyle(document.querySelector("main.session-view") as HTMLElement).fontFamily,
    title: getComputedStyle(document.querySelector(".session-title") as HTMLElement).fontFamily,
  }));
  expect(faces.body).not.toMatch(/Garamond|Georgia|Old Standard/);
  expect(faces.body).toMatch(/system-ui/);
  expect(faces.title).toContain("JetBrains Mono");
}

/** The bar reads name, tabs, then tools — the tools pinned to the right. */
export async function expectBarOrder(page: Page): Promise<void> {
  const bar = page.locator("#session-bar");
  await expect(bar).toBeVisible();
  await expect(page.locator(".session-chrome")).toBeHidden();
  const order = await bar.evaluate((el) => {
    const name = el.querySelector("#bar-session-name") as HTMLElement;
    const tabs = el.querySelector(".bar-tabs") as HTMLElement;
    const tools = el.querySelector(".bar-tools") as HTMLElement;
    const barBox = el.getBoundingClientRect();
    const box = (node: Element | null): { left: number; right: number } => {
      const rect = node?.getBoundingClientRect() ?? new DOMRect();
      return { left: rect.left, right: rect.right };
    };
    return {
      name: box(name),
      tabs: box(tabs),
      tools: box(tools),
      barRight: barBox.right,
      tabIds: [...tabs.querySelectorAll("button")].map((tab) => tab.id),
      toolIds: [...tools.children]
        .filter((node) => node.tagName === "BUTTON" || node.tagName === "SPAN")
        .map((node) => (node as HTMLElement).id),
    };
  });
  // The name leads, the tabs follow it, the tools close the row at right.
  expect(order.name.left).toBeLessThan(order.tabs.left);
  expect(order.tabs.left).toBeLessThan(order.tools.left);
  expect(order.barRight - order.tools.right).toBeLessThanOrEqual(16);
  // Tabs in bar order: Session, Files, Graphs, Web.
  expect(order.tabIds).toEqual(["bar-tab-session", "bar-tab-files", "bar-tab-graphs", "bar-tab-web"]);
  // Tools in bar order: zoom out, the size, zoom in, Builder, Quick,
  // Attach, dictate, fullscreen and the menu — skipping whatever the
  // session never offered.
  const canonical = [
    "term-zoom-out",
    "bar-font-px",
    "term-zoom-in",
    "term-builder",
    "term-quickinput",
    "term-attach",
    "term-dictate",
    "term-fullscreen",
    "bar-menu",
  ];
  const present = order.toolIds.filter((id) => canonical.includes(id));
  const sorted = [...present].sort((a, b) => canonical.indexOf(a) - canonical.indexOf(b));
  expect(present).toEqual(sorted);
  for (const id of ["term-zoom-out", "bar-font-px", "term-zoom-in", "term-builder", "bar-menu"]) {
    expect(present).toContain(id);
  }
  // Every bar button names itself on hover and for readers.
  for (const id of order.toolIds.filter((id) => id !== "bar-font-px")) {
    const button = bar.locator(`#${id}`);
    await expect(button).toHaveAttribute("title", /.+/);
    await expect(button).toHaveAttribute("aria-label", /.+/);
  }
  // No two tool buttons share an icon: the tabs are text-only.
  const glyphs = await bar.locator(".bar-tools button").evaluateAll((buttons) =>
    buttons.map((button) => button.querySelector("svg")?.outerHTML ?? "text"),
  );
  const icons = glyphs.filter((glyph) => glyph !== "text");
  expect(new Set(icons).size).toBe(icons.length);
}

/** The active tab wears the accent underline; the others wear none. */
export async function expectActiveTab(page: Page, id: string): Promise<void> {
  for (const tab of ["bar-tab-session", "bar-tab-files", "bar-tab-graphs", "bar-tab-web"]) {
    await expect(page.locator(`#${tab}`)).toHaveAttribute(
      "aria-selected",
      tab === id ? "true" : "false",
    );
  }
  const shadow = await page
    .locator(`#${id}`)
    .evaluate((el) => getComputedStyle(el).boxShadow);
  expect(shadow).toContain("inset");
  expect(shadow).toMatch(/-2px/);
}

export async function railBox(page: Page): Promise<{ left: number; right: number; width: number }> {
  const box = await page.locator("aside.rail").boundingBox();
  if (!box) {
    throw new Error("no box for .rail");
  }
  return { left: box.x, right: box.x + box.width, width: box.width };
}

export async function openOwner(page: Page, query = ""): Promise<void> {
  await page.goto(`/fake.html${query}`);
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
  // The column card opens the session, like the list row would.
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  // The host pushes a fourth shelf file 2 s after attach and the lists
  // repaint around it: wait it out before grabbing rows, so a repaint
  // never detaches them mid-assertion.
  await expect
    .poll(() => page.evaluate(() => document.querySelector("#pane-files-badge")?.textContent ?? ""))
    .toBe("1");
}

export async function openGuest(page: Page, query = "screen=guest"): Promise<void> {
  await page.goto(`/fake.html?${query}`);
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}
