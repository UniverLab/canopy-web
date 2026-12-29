// SPDX-License-Identifier: Apache-2.0
// The computer layout for the home and graph screens: at 1280x800 and
// 1920x1080 the home, the graph and the guest's shared sessions screens
// use up to 88rem of width with a 2rem gutter and never scroll the page
// sideways. The header is one row, the owner's home shows Sessions and
// Graphs side by side under Overview with Files on its own tab, the graph
// drawing fills the window beside its 380px specs column, and the guest's
// sessions form a card grid with columns of at least 320px.
import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1920x1080", width: 1920, height: 1080 },
] as const;

/** The page never scrolls sideways on the computer layout. */
async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  const measured = await page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return { scroll: el.scrollWidth, view: window.innerWidth };
  });
  expect(measured.view).toBe(width);
  expect(measured.scroll).toBeLessThanOrEqual(measured.view);
}

for (const viewport of VIEWPORTS) {
  test(`the home overview shows sessions and graphs side by side at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();

    // One header row: the brand at the left, the controls at the right.
    // The phone DOM is kept (a .topbar-row wrapper plus the metrics strip
    // as its own item); the computer row is CSS order only, so the wrapper
    // flattens away with display:contents and has no box to measure.
    await expect(page.locator(".topbar .topbar-row")).toHaveCount(1);
    const headerRow = await page.evaluate(() => {
      const brand = document.getElementById("brand-home")?.getBoundingClientRect() ?? null;
      const host = document.querySelector(".topbar .host")?.getBoundingClientRect() ?? null;
      const inner = document.querySelector(".topbar .topbar-inner")?.getBoundingClientRect() ?? null;
      const last =
        document.querySelector(".topbar .disconnect")?.getBoundingClientRect() ??
        document.querySelector(".topbar #conn-disconnect")?.getBoundingClientRect() ??
        null;
      if (!brand || !host || !inner || !last) {
        return null;
      }
      return {
        brandRight: brand.right,
        hostLeft: host.left,
        overlap: Math.min(brand.bottom, host.bottom) - Math.max(brand.top, host.top),
        innerRight: inner.right,
        lastRight: last.right,
      };
    });
    expect(headerRow).not.toBeNull();
    // The controls sit beside the brand on the same row, not below it.
    expect(headerRow!.hostLeft).toBeGreaterThanOrEqual(headerRow!.brandRight);
    expect(headerRow!.overlap).toBeGreaterThan(0);
    // The control group rides at the row's right edge (margin-left:auto on
    // the first control): the last control ends near the inner row's edge.
    expect(headerRow!.innerRight - headerRow!.lastRight).toBeLessThanOrEqual(24);

    // The tab row offers Overview and Files: no Sessions or Graphs tabs.
    await expect(page.locator('[data-tab="sessions"]')).toHaveText("Overview");
    await expect(page.locator('[data-tab="graphs"]')).toHaveCount(0);
    await expect(page.locator('[data-tab="files"]')).toBeVisible();

    // Overview paints both lists: the sessions and the five graphs.
    await expect(page.locator(".graph-row")).toHaveCount(5);
    // Each Overview column carries its own title.
    await expect(page.locator('#home-pane-overview #session-list .sessions-head h2')).toHaveText("Sessions");
    await expect(page.locator('#home-pane-overview #home-graphs-host .sessions-head h2')).toHaveText("Graphs");
    const lists = await page.evaluate(() => {
      const sessions = document.getElementById("session-list")?.getBoundingClientRect() ?? null;
      const graphs = document.getElementById("home-graphs-host")?.getBoundingClientRect() ?? null;
      if (!sessions || !graphs) {
        return null;
      }
      return {
        sessionsRight: sessions.right,
        graphsLeft: graphs.left,
        sessionsTop: sessions.top,
        graphsBottom: graphs.bottom,
      };
    });
    expect(lists).not.toBeNull();
    // Side by side: the graphs start where the sessions end, on the
    // same band of the page.
    expect(lists!.graphsLeft).toBeGreaterThanOrEqual(lists!.sessionsRight);
    expect(lists!.graphsBottom).toBeGreaterThan(lists!.sessionsTop);
    await expectNoSidewaysScroll(page, viewport.width);

    // Files keeps its own tab: the flip shows the union page, and coming
    // back restores Overview with both lists.
    await page.locator('[data-tab="files"]').click();
    await expect(page.locator(".shelf-page")).toBeVisible();
    await expect(page.locator("#home-pane-overview")).toBeHidden();
    await page.locator('[data-tab="sessions"]').click();
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    await expect(page.locator(".graph-row")).toHaveCount(5);
    await expectNoSidewaysScroll(page, viewport.width);
  });

  test(`the graph drawing fills the window beside the 380px specs at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    // The graphs list arrives after the Overview asks the host for it.
    await expect(page.locator(".graph-row")).toHaveCount(5);
    await page.locator('[data-graph="g-loop"]').click();
    await expect(page.locator("main.graph-view")).toBeVisible();
    await expect(page.locator("#graph-stage .plate-svg")).toBeVisible();

    // The specs ride a 380px column at the drawing's right.
    const specs = await page.locator(".graph-specs").boundingBox();
    expect(specs).not.toBeNull();
    expect(Math.abs((specs?.width ?? 0) - 380)).toBeLessThanOrEqual(2);
    // The drawing fills the window below the title row: at least 300px
    // tall, beside the specs, with no sideways scroll.
    const stage = await page.locator("#graph-stage").boundingBox();
    expect(stage).not.toBeNull();
    expect(stage?.height ?? 0).toBeGreaterThanOrEqual(300);
    expect((stage?.x ?? 0) + (stage?.width ?? 0)).toBeLessThanOrEqual(
      (specs?.x ?? 0) + 2,
    );
    await expect(page.locator("#spec-list .spec-row")).toHaveCount(4);
    await expectNoSidewaysScroll(page, viewport.width);
  });

  test(`the guest sessions form a 320px-minimum card grid at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html?screen=guest");
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    const grid = await page.evaluate(() => {
      const list = document.getElementById("guest-list");
      if (!list) {
        return null;
      }
      // renderSessions keeps the phone structure (heading, group titles,
      // one ul per group), so each .session-list is the grid and the
      // [data-session] buttons are the cards.
      const lists = [...list.querySelectorAll<HTMLElement>(".session-list")].map(
        (ul) => getComputedStyle(ul).display,
      );
      const cards = [...list.querySelectorAll<HTMLElement>("[data-session]")].map(
        (card) => card.getBoundingClientRect().width,
      );
      return { displays: lists, cards };
    });
    expect(grid).not.toBeNull();
    expect(grid!.displays.length).toBeGreaterThan(0);
    for (const display of grid!.displays) {
      expect(display).toBe("grid");
    }
    expect(grid!.cards.length).toBeGreaterThan(0);
    for (const width of grid!.cards) {
      expect(width).toBeGreaterThanOrEqual(319);
    }
    await expectNoSidewaysScroll(page, viewport.width);
  });
}
