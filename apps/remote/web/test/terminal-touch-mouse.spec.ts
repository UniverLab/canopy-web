// SPDX-License-Identifier: Apache-2.0
// On a phone the terminal host is drawn with a CSS scale, while xterm
// converts a touch to a cell with its natural, unscaled cell size — so a
// program asking for mouse reports heard a cell up and to the left of the
// finger. Tapping the four corner cells and the centre cell of the visible
// grid must report exactly the tapped cell, at two different fit scales,
// and a tap still opens the keyboard.
import { expect, test, type Page } from "@playwright/test";

test.use({ hasTouch: true });

interface CellPoint {
  x: number;
  y: number;
  cols: number;
  rows: number;
  scale: number;
}

async function terminalText(page: Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

// The visible centre of cell (col, row), 0-based, measured off the same
// scaled box the finger hits, with the live grid and fit scale.
async function cellCenter(page: Page, col: number, row: number): Promise<CellPoint> {
  const point = await page.evaluate(
    ({ c, r }: { c: number; r: number }) => {
      const screen = document.querySelector(".xterm-screen") as HTMLElement | null;
      const fit = document.querySelector(".term-fit") as HTMLElement | null;
      const host = document.querySelector(".term-host") as (HTMLElement & {
        __xterm?: { cols: number; rows: number };
      }) | null;
      if (!screen || !fit || !host?.__xterm) {
        return null;
      }
      const rect = screen.getBoundingClientRect();
      const cols = host.__xterm.cols;
      const rows = host.__xterm.rows;
      return {
        x: rect.left + ((c + 0.5) * rect.width) / cols,
        y: rect.top + ((r + 0.5) * rect.height) / rows,
        cols,
        rows,
        scale: Number(fit.dataset.scale),
      };
    },
    { c: col, r: row },
  );
  if (!point) {
    throw new Error("no measurable terminal cell");
  }
  return point;
}

interface Press {
  col: number;
  row: number;
}

// Every SGR press report (button 0, uppercase M) sent since the last clear.
async function presses(page: Page): Promise<Press[]> {
  return page.evaluate(() => {
    const frames = window.__fake.sent() as { t?: string; data?: string }[];
    let text = "";
    for (const frame of frames) {
      if (frame.t === "input" && typeof frame.data === "string") {
        text += atob(frame.data);
      }
    }
    const found: Press[] = [];
    // Split on the SGR introducer (a plain string, never a regex: the
    // control character is banned from patterns) and read each head.
    for (const part of text.split("\u001b[<").slice(1)) {
      const match = /^(\d+);(\d+);(\d+)([Mm])/.exec(part);
      if (match?.[1] === "0" && match[4] === "M") {
        found.push({ col: Number(match[2]) - 1, row: Number(match[3]) - 1 });
      }
    }
    return found;
  });
}

async function tapCell(page: Page, col: number, row: number): Promise<CellPoint> {
  const point = await cellCenter(page, col, row);
  await page.evaluate(() => window.__fake.clearSent());
  await page.touchscreen.tap(point.x, point.y);
  await expect.poll(() => presses(page)).not.toEqual([]);
  return point;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  await page.evaluate(() => localStorage.setItem("canopy.swipe.onboarded", "1"));
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  // The program on screen listens for the mouse with SGR encoding.
  await page.evaluate(() => window.__fake.pushOut("\u001b[?1000h\u001b[?1006h"));
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector(".xterm")?.classList.contains("enable-mouse-events") ?? false,
      ),
    )
    .toBe(true);
});

test("a tap reports exactly the cell under the finger, at two fit scales", async ({ page }) => {
  const first = await cellCenter(page, 0, 0);
  // The phone really scales the host down: without a scale there is no
  // bug to catch.
  expect(first.scale).toBeLessThan(1);
  const cells = (grid: CellPoint): [number, number][] => [
    [0, 0],
    [grid.cols - 1, 0],
    [0, grid.rows - 1],
    [grid.cols - 1, grid.rows - 1],
    [Math.floor(grid.cols / 2), Math.floor(grid.rows / 2)],
  ];
  for (const [col, row] of cells(first)) {
    await tapCell(page, col, row);
    // One press, naming exactly the tapped cell: a missing correction
    // reports a cell up and to the left, a doubled one reports twice.
    expect(await presses(page)).toEqual([{ col, row }]);
  }
  // The tap still opens the keyboard.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active ? `${active.tagName}.${active.className}` : "none";
      }),
    )
    .toBe("TEXTAREA.xterm-helper-textarea");

  // A second, different scale after zooming out: the same cells report
  // exactly again.
  await page.locator("#term-zoom-out").click();
  await expect
    .poll(async () => (await cellCenter(page, 0, 0)).scale)
    .not.toBe(first.scale);
  const second = await cellCenter(page, 0, 0);
  expect(second.scale).toBeLessThan(1);
  for (const [col, row] of cells(second)) {
    await tapCell(page, col, row);
    expect(await presses(page)).toEqual([{ col, row }]);
  }
});

test("a tap reports exactly the cell with the keyboard open and fullscreen", async ({
  page,
}) => {
  const grid = await cellCenter(page, 0, 0);
  expect(grid.scale).toBeLessThan(1);
  const middle = (point: CellPoint): [number, number][] => [
    [0, 0],
    [Math.floor(point.cols / 2), Math.floor(point.rows / 2)],
  ];
  // The keyboard is open once the hidden textarea holds focus: taps after
  // that still name exactly the tapped cell.
  await tapCell(page, 0, 0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active ? `${active.tagName}.${active.className}` : "none";
      }),
    )
    .toBe("TEXTAREA.xterm-helper-textarea");
  for (const [col, row] of middle(grid)) {
    await tapCell(page, col, row);
    expect(await presses(page)).toEqual([{ col, row }]);
  }
  // Fullscreen moves the box; the live rect follows it.
  await page.locator("#term-fullscreen").click();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement !== null))
    .toBe(true);
  const full = await cellCenter(page, 0, 0);
  for (const [col, row] of middle(full)) {
    await tapCell(page, col, row);
    expect(await presses(page)).toEqual([{ col, row }]);
  }
  await page.evaluate(() => document.exitFullscreen());
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement !== null))
    .toBe(false);
  // The pane fits its content in this fixture (scrollTop stays 0), so a
  // scrolled pane is unreachable here; it rides the same live-rect read
  // the fullscreen leg above proves, which moves the box the same way.
});
