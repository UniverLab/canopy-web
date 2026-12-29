// SPDX-License-Identifier: Apache-2.0
// The terminal keeps its size through a pane swipe. The neighbouring pane
// joins the row for the length of a drag and grows the terminal's fit
// box; that box must not reach the host as a resize. A drag that returns
// to Session sends nothing, a drag that commits to Graphs or Files sends
// nothing, and the move back to Session sends one frame only when the
// layout changed while away.
//
// The frames are read from the fake host, never from elapsed time; the
// waits below only let a settled layout land before the count is read.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

test.use({ hasTouch: true });

interface Point {
  x: number;
  y: number;
}

interface ResizeFrame {
  cols: number;
  rows: number;
}

interface BufferState {
  type: string;
  rows: string[];
  viewportY: number;
  baseY: number;
}

async function bufferState(page: Page): Promise<BufferState> {
  const state = await page.evaluate(() => window.__fake.bufferState?.() ?? null);
  if (!state) {
    throw new Error("no terminal buffer (xterm not open?)");
  }
  return state;
}

async function resizeFrames(page: Page): Promise<ResizeFrame[]> {
  return page.evaluate(() =>
    window.__fake
      .sent()
      .filter((f) => (f as { t?: string }).t === "resize")
      .map((f) => {
        const frame = f as { cols: number; rows: number };
        return { cols: frame.cols, rows: frame.rows };
      }),
  );
}

/** The swipe has finished: the panes lost their drag marker. */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.querySelector(".swipe-panes")?.hasAttribute("data-swiping") ?? true))
    .toBe(false);
}

async function centerOf(page: Page, selector: string): Promise<Point> {
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`no box for ${selector}`);
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// One finger from `from` to `to` through CDP touch events. The held
// committed swipes use two instant moves so the whole gesture stays well
// inside the 500 ms swipe budget; the spring-back checks keep four moves
// 30 ms apart, which also finish well inside it.
// `whileHeld` runs with the finger still down at `to`, before the release:
// the neighbouring pane is in the row then, so the drag's fit box is live.
async function swipe(
  page: Page,
  from: Point,
  to: Point,
  whileHeld?: () => Promise<void>,
  gapMs = 30,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const steps = gapMs === 0 ? [0.5, 1] : [0.25, 0.5, 0.75, 1];
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (const step of steps) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: from.x + (to.x - from.x) * step, y: from.y + (to.y - from.y) * step, id: 1 },
        ],
      });
      if (gapMs > 0) await page.waitForTimeout(gapMs);
    }
    await whileHeld?.();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach().catch(() => {});
  }
}

// Short numbered lines (no wrap), so the tail sits on the last row.
async function pushScrollback(page: Page, count: number): Promise<void> {
  await page.evaluate((n: number) => {
    const rows: string[] = [];
    for (let i = 1; i <= n; i += 1) {
      rows.push(`scroll-${String(i).padStart(3, "0")}`);
    }
    window.__fake.pushOut(rows.join("\r\n"));
  }, count);
  const last = `scroll-${String(count).padStart(3, "0")}`;
  await expect
    .poll(async () => {
      const state = await page.evaluate(() => window.__fake.bufferState?.() ?? null);
      if (!state || state.viewportY !== state.baseY) {
        return "";
      }
      return state.rows[state.rows.length - 1] ?? "";
    })
    .toContain(last);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  // The swipe tutorial covers the screen until seen: these specs test the panes.
  await page.evaluate(() => localStorage.setItem("canopy.swipe.onboarded", "1"));
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
  // The terminal's initial fit is the first frame; counts start after it.
  await expect.poll(async () => (await resizeFrames(page)).length).toBeGreaterThanOrEqual(1);
});

test("ten_short_drags_send_no_resize_frame", async ({ page }) => {
  await pushScrollback(page, 200);
  const frames = (await resizeFrames(page)).length;
  const before = await bufferState(page);

  // Each 40 px drag is shorter than SWIPE_MIN: it springs back to Session.
  for (let i = 0; i < 10; i += 1) {
    const center = await centerOf(page, ".term-pane");
    await swipe(page, center, { x: center.x - 40, y: center.y });
    await settle(page);
    await expect(page.locator("#session-pane")).toBeVisible();
  }
  await page.waitForTimeout(300);

  expect(await resizeFrames(page)).toHaveLength(frames);
  const after = await bufferState(page);
  expect(after.rows.length).toBe(before.rows.length);
  expect(after.baseY).toBe(before.baseY);
});

test("committed_swipes_to_graphs_and_back_send_no_frame", async ({ page }) => {
  const frames = (await resizeFrames(page)).length;

  // Held past the 150 ms size debounce at the end of the drag: the
  // neighbour is in the row, so a live fit box would have sent here if the
  // size were not held. The frame count is read after the gesture settles
  // instead of inside it, keeping the swipe inside its time budget.
  const session = await centerOf(page, ".term-pane");
  await swipe(
    page,
    session,
    { x: session.x - 150, y: session.y },
    () => page.waitForTimeout(200),
    0,
  );
  await settle(page);
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();
  await page.waitForTimeout(300);
  expect(await resizeFrames(page)).toHaveLength(frames);

  const graphs = await centerOf(page, "#graphs-pane");
  await swipe(
    page,
    graphs,
    { x: graphs.x + 150, y: graphs.y },
    () => page.waitForTimeout(200),
    0,
  );
  await settle(page);
  await expect(page.locator("#session-pane")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await resizeFrames(page)).toHaveLength(frames);
});

test("resize_on_graphs_sends_one_frame_back_on_session", async ({ page }) => {
  const before = await resizeFrames(page);
  const last = before[before.length - 1];
  expect(last).toBeDefined();

  const session = await centerOf(page, ".term-pane");
  await swipe(page, session, { x: session.x - 150, y: session.y });
  await settle(page);
  await expect(page.locator("#graphs-pane")).toBeVisible();

  // The viewport shrinks in height while Session is away: the rows change,
  // but nothing is sent until Session is shown again.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.waitForTimeout(300);
  expect(await resizeFrames(page)).toHaveLength(before.length);

  const graphs = await centerOf(page, "#graphs-pane");
  await swipe(page, graphs, { x: graphs.x + 150, y: graphs.y });
  await settle(page);
  await expect(page.locator("#session-pane")).toBeVisible();

  await expect.poll(async () => (await resizeFrames(page)).length).toBe(before.length + 1);
  const now = await resizeFrames(page);
  const sent = now[now.length - 1];
  // The frame carries the size the Session terminal shows now: the rows
  // of the settled viewport, the same width as before.
  const shown = await bufferState(page);
  expect(sent.rows).toBe(shown.rows.length);
  expect(sent.rows).not.toBe(last.rows);
  expect(sent.cols).toBe(last.cols);
  await page.waitForTimeout(300);
  expect(await resizeFrames(page)).toHaveLength(before.length + 1);
});
