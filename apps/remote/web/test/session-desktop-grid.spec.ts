// SPDX-License-Identifier: Apache-2.0
// The computer layout's grid is the session's grid: on a wide window the
// columns the host is told are the columns xterm draws, the zoom buttons
// change the text size with the grid following, and the pointer passing
// over a program that listens to the mouse never takes the size back from
// the computer the person is typing on.
import { expect, test, type Page } from "@playwright/test";

interface Grid {
  cols: number;
  rows: number;
  font: number;
  screenW: number;
  paneW: number;
}

async function grid(page: Page): Promise<Grid> {
  return page.evaluate(() => {
    const host = document.querySelector(".term-host") as HTMLElement & {
      __xterm: { cols: number; rows: number; options: { fontSize: number } };
    };
    const pane = document.querySelector("#term-pane") as HTMLElement;
    const screen = document.querySelector(".xterm-screen") as HTMLElement;
    return {
      cols: host.__xterm.cols,
      rows: host.__xterm.rows,
      font: host.__xterm.options.fontSize,
      screenW: screen.getBoundingClientRect().width,
      paneW: pane.clientWidth,
    };
  });
}

async function resizes(page: Page): Promise<{ cols: number; rows: number }[]> {
  return page.evaluate(() =>
    (window.__fake.sent() as { t?: string; cols: number; rows: number }[])
      .filter((frame) => frame.t === "resize")
      .map(({ cols, rows }) => ({ cols, rows })),
  );
}

/** The host's last word equals what xterm draws, and it fills the panel. */
async function expectInStep(page: Page): Promise<Grid> {
  await expect
    .poll(async () => {
      const now = await grid(page);
      const last = (await resizes(page)).at(-1);
      return last?.cols === now.cols && last.rows === now.rows && now.screenW > now.paneW * 0.95;
    })
    .toBe(true);
  return grid(page);
}

test("a wide window draws the columns the host was told, and zoom keeps them in step", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 950 });
  await page.goto("/fake.html");
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
  const start = await expectInStep(page);
  expect(start.cols).toBeGreaterThan(150);

  await page.locator("#term-zoom-in").click();
  await page.locator("#term-zoom-in").click();
  await expect.poll(async () => (await grid(page)).cols).toBeLessThan(start.cols);
  const bigger = await expectInStep(page);
  expect(bigger.font).toBe(start.font + 2);

  await page.locator("#term-zoom-out").click();
  await expect.poll(async () => (await grid(page)).cols).toBeGreaterThan(bigger.cols);
  expect((await expectInStep(page)).font).toBe(start.font + 1);
});

test("the pointer over the terminal never takes the size back; a click does", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 950 });
  await page.goto("/fake.html");
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
  const mine = await expectInStep(page);
  // The program listens to every mouse move, and the computer sets its size.
  await page.evaluate(() => window.__fake.pushOut("\u001b[?1003h\u001b[?1006h"));
  await page.evaluate(() => window.__fake.resizeFromElsewhere?.(70, 30));
  await expect.poll(async () => (await grid(page)).cols).toBe(70);
  await page.evaluate(() => window.__fake.clearSent());
  const box = (await page.locator(".xterm-screen").boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.move(box.x + 200, box.y + 120, { steps: 8 });
  // The moves reach the program, so the reports did go out.
  await expect.poll(() => page.evaluate(() => window.__fake.sent().length)).toBeGreaterThan(0);
  expect(await resizes(page)).toEqual([]);
  expect((await grid(page)).cols).toBe(70);
  // A click takes it, once, at this window's size.
  await page.mouse.click(box.x + 200, box.y + 120);
  await expect.poll(async () => (await grid(page)).cols).toBe(mine.cols);
  await expectInStep(page);
});

test("a long Files list scrolls in its panel and the terminal keeps its height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1716, height: 950 });
  await page.goto("/fake.html");
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  await expect(page.locator("#term-pane")).toBeVisible();
  await page.locator("#bar-tab-files").click();
  await expect(page.locator("#side-panel")).toBeVisible();
  const before = await page.locator("#term-pane").boundingBox();
  await page.evaluate(() => {
    const tall = document.createElement("div");
    tall.style.cssText = "flex:none;height:4000px";
    document.querySelector("#side-panel-body")?.append(tall);
  });
  const after = await page.locator("#term-pane").boundingBox();
  expect(after?.height).toBe(before?.height);
  const sizes = await page.evaluate(() => {
    // The bar's CSS scrolls the panel body, never the aside or the page.
    const body = document.querySelector("#side-panel-body") as HTMLElement;
    return {
      page: document.documentElement.scrollHeight - window.innerHeight,
      panel: body.scrollHeight - body.clientHeight,
    };
  });
  expect(sizes.page).toBeLessThanOrEqual(0);
  expect(sizes.panel).toBeGreaterThan(1000);
});

test("Shift+Enter starts a new line and Enter submits", async ({ page }) => {
  await page.setViewportSize({ width: 1716, height: 950 });
  await page.goto("/fake.html");
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  const keys = page.locator(".xterm-helper-textarea");
  await keys.focus();
  await page.evaluate(() => window.__fake.clearSent());
  await keys.press("Shift+Enter");
  await keys.press("Enter");
  const input = await page.evaluate(() =>
    (window.__fake.sent() as { t?: string; data?: string }[])
      .filter((frame) => frame.t === "input")
      .map((frame) => atob(frame.data ?? "")),
  );
  expect(input).toEqual(["\x1b\r", "\r"]);
});
