// SPDX-License-Identifier: Apache-2.0
// Computer Overview graphs board at 1280, 1716 and 2560 px wide:
// active graphs (running, paused, waiting, failed) as two-column cards,
// two-line spec clipping, 13-of-17 segmented bar, finished list rows
// with monospace directory and spec totals, empty state, opening a graph
// from a card and from a row, and no session or machine panels inside Overview.
import { expect, test, type Page } from "@playwright/test";

const WIDTHS = [1280, 1716, 2560] as const;

async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  const measured = await page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return { scroll: el.scrollWidth, view: window.innerWidth };
  });
  expect(measured.view).toBe(width);
  expect(measured.scroll).toBeLessThanOrEqual(measured.view);
}

for (const width of WIDTHS) {
  test(`shows running, paused, waiting and failed cards in two columns at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/fake.html?board=on");
    const overview = page.locator("#home-pane-overview");
    await expect(overview.locator(".graph-card").first()).toBeVisible();

    // No session or machine content inside Overview; sessions stay in the side column.
    await expect(overview.locator("[data-session]")).toHaveCount(0);
    await expect(overview.locator("#session-list")).toHaveCount(0);
    await expect(overview.locator(".metrics-strip")).toHaveCount(0);
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();

    // Running section heading includes the count of active graphs (9: 4 default + g-wait, g-approval, g-long, g-big, g-wide).
    await expect(overview.locator(".graph-board-title")).toHaveText("Running 9");
    await expect(overview.locator('.graph-card[data-graph="g-loop"]')).toBeVisible();
    await expect(overview.locator('.graph-card[data-graph="g-paused"]')).toBeVisible();
    await expect(overview.locator('.graph-card[data-graph="g-wait"]')).toBeVisible();
    await expect(overview.locator('.graph-card[data-graph="g-approval"]')).toBeVisible();
    await expect(overview.locator('.graph-card[data-graph="g-failed"]')).toBeVisible();

    // A graph waiting for approval reads waiting in text as well as colour.
    const waiting = overview.locator('.graph-card[data-graph="g-approval"]');
    await expect(waiting).toHaveAttribute("data-status", "waiting");
    await expect(waiting.locator(".status-word")).toHaveText("waiting");

    // Blocked card states blocked in text as well as colour.
    const blocked = overview.locator('.graph-card[data-graph="g-wait"]');
    await expect(blocked).toHaveAttribute("data-status", "blocked");
    await expect(blocked.locator(".status-word")).toHaveText("blocked");

    // Failed card states failed in text as well as colour.
    const failed = overview.locator('.graph-card[data-graph="g-failed"]');
    await expect(failed).toHaveAttribute("data-status", "failed");
    await expect(failed.locator(".status-word")).toHaveText("failed");
    await expect(failed.locator(".graph-card-node")).toHaveText("gate");

    // Two equal columns on the Running grid.
    const gridCols = await overview.locator(".graph-board-grid").evaluate((grid) => {
      const cards = [...grid.querySelectorAll<HTMLElement>(".graph-card")].slice(0, 2);
      return cards.map((card) => {
        const box = card.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width };
      });
    });
    expect(gridCols).toHaveLength(2);
    expect(Math.abs(gridCols[0].y - gridCols[1].y)).toBeLessThanOrEqual(1);
    expect(Math.abs(gridCols[0].width - gridCols[1].width)).toBeLessThanOrEqual(2);
    expect(gridCols[1].x).toBeGreaterThan(gridCols[0].x + gridCols[0].width);

    // Nothing inside a card changes graph state (the card itself is the sole button).
    const nestedButtons = await overview.locator(".graph-card button").count();
    expect(nestedButtons).toBe(0);

    // Long spec text is clipped at two lines.
    const longSpec = await overview
      .locator('.graph-card[data-graph="g-long"] .graph-card-spec')
      .evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          lineClamp: style.webkitLineClamp,
          overflow: style.overflow,
        };
      });
    expect(longSpec.lineClamp).toBe("2");
    expect(longSpec.overflow).toBe("hidden");
    expect(longSpec.scrollHeight).toBeGreaterThan(longSpec.clientHeight);

    // Segmented progress bar for 13 of 17 specs: 13 filled + 1 current + 3 pending.
    const big = overview.locator('.graph-card[data-graph="g-big"]');
    await expect(big.locator(".spec-seg")).toHaveCount(17);
    await expect(big.locator('.spec-seg[data-seg="done"]')).toHaveCount(13);
    await expect(big.locator('.spec-seg[data-seg="current"]')).toHaveCount(1);
    await expect(big.locator('.spec-seg[data-seg="pending"]')).toHaveCount(3);
    await expect(big.locator(".graph-specs-count")).toHaveText("13 of 17 specs");
    await expect(big.locator(".graph-dir")).toHaveText("big-repo");
    const bigDirFont = await big.locator(".graph-dir").evaluate((el) => getComputedStyle(el).fontFamily);
    expect(bigDirFont).toMatch(/mono/i);

    // Finished section rows: no box, thin bottom separator, monospace dir, total specs.
    const finished = overview.locator('[data-board-section="finished"]');
    await expect(finished.locator("h2")).toHaveText("Finished");
    const bigDone = finished.locator('.graph-finished-row[data-graph="g-big-done"]');
    await expect(bigDone.locator(".graph-name")).toHaveText("archive-run");
    await expect(bigDone.locator(".graph-dir")).toHaveText("archive");
    await expect(bigDone.locator(".graph-specs-total")).toHaveText("71 specs");
    const rowStyle = await bigDone.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        borderTop: style.borderTopWidth,
        borderLeft: style.borderLeftWidth,
        borderRight: style.borderRightWidth,
        borderBottom: style.borderBottomWidth,
        bg: style.backgroundColor,
      };
    });
    expect(rowStyle.borderTop).toBe("0px");
    expect(rowStyle.borderLeft).toBe("0px");
    expect(rowStyle.borderRight).toBe("0px");
    expect(rowStyle.borderBottom).toBe("1px");
    expect(rowStyle.bg).toBe("rgba(0, 0, 0, 0)");

    await expectNoSidewaysScroll(page, width);
  });

  test(`opens a graph from a card and from a finished row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/fake.html?board=on");
    const overview = page.locator("#home-pane-overview");
    await expect(overview.locator('.graph-card[data-graph="g-loop"]')).toBeVisible();

    await overview.locator('.graph-card[data-graph="g-loop"]').click();
    await expect(page.locator("main.graph-view")).toBeVisible();
    await expect(page.locator("#graph-stage .plate-svg")).toBeVisible();

    await page.locator("#brand-home").click();
    await expect(overview.locator('.graph-finished-row[data-graph="g-big-done"]')).toBeVisible();
    await overview.locator('.graph-finished-row[data-graph="g-big-done"]').click();
    await expect(page.locator("main.graph-view")).toBeVisible();
    await expect(page.locator("#graph-stage .plate-svg")).toBeVisible();
    await expectNoSidewaysScroll(page, width);
  });

  test(`shows one empty line with no graphs at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/fake.html?graphs=empty");
    const overview = page.locator("#home-pane-overview");
    await expect(overview.locator(".graph-board-empty")).toHaveText("No graphs on this machine");
    await expect(overview.locator(".graph-card")).toHaveCount(0);
    await expect(overview.locator(".graph-finished-row")).toHaveCount(0);
    await expect(overview.locator("[data-session]")).toHaveCount(0);
    await expectNoSidewaysScroll(page, width);
  });
}
