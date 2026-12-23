// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The remote terminal runs on @xterm/xterm 6. These specs pin the four
// behaviours the operator depends on at phone size (390x844): the screen
// fits the host width, the alternate buffer toggles on DEC 1049, and a
// one-finger drag scrolls history. The WebGL renderer has no .xterm-rows
// text, so buffer state is read through xterm itself, never the DOM text.
test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

interface Point {
  x: number;
  y: number;
}

async function terminalText(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

async function activeBufferType(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => {
    const host = document.querySelector(".term-host") as
      | (HTMLElement & { __xterm?: { buffer: { active: { type: string } } } })
      | null;
    return host?.__xterm?.buffer.active.type ?? "missing";
  });
}

async function scrollState(
  page: import("@playwright/test").Page,
): Promise<{ viewportY: number; baseY: number }> {
  return page.evaluate(() => {
    const host = document.querySelector(".term-host") as
      | (HTMLElement & { __xterm?: { buffer: { active: { viewportY: number; baseY: number } } } })
      | null;
    const buffer = host?.__xterm?.buffer.active;
    return { viewportY: buffer?.viewportY ?? -1, baseY: buffer?.baseY ?? -1 };
  });
}

async function paneCenter(page: import("@playwright/test").Page): Promise<Point> {
  const box = await page.locator(".term-pane").boundingBox();
  if (!box) {
    throw new Error("no .term-pane box");
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// One finger through CDP touch events in slow steps, so the drag stays
// under the fling gate and the assertions see the drag alone.
async function swipe(page: import("@playwright/test").Page, from: Point, to: Point): Promise<void> {
  const steps = Math.max(2, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / 10));
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (let i = 1; i <= steps; i += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: from.x + ((to.x - from.x) * i) / steps,
            y: from.y + ((to.y - from.y) * i) / steps,
            id: 1,
          },
        ],
      });
      await page.waitForTimeout(50);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach().catch(() => {});
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto("/fake.html");
  // Past the swipe tutorial like the touch-scroll specs: the drag under
  // test targets the terminal, never the onboarding overlay.
  await page.evaluate(() => localStorage.setItem("canopy.swipe.onboarded", "1"));
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
});

test("the xterm screen fits the host width at phone size", async ({ page }) => {
  await expect(page.locator(".term-fit")).toHaveAttribute("data-row-height", /^\d+$/);
  const screen = page.locator(".term-host .xterm-screen");
  await expect(screen).toBeVisible();
  // The fit scale targets the panel (.term-fit), so the visual screen must
  // fit inside it, and the pane must not scroll sideways.
  const fitBox = await page.locator(".term-fit").boundingBox();
  const screenBox = await screen.boundingBox();
  if (!fitBox || !screenBox) {
    throw new Error("no .term-fit or .xterm-screen box");
  }
  expect(screenBox.width).toBeLessThanOrEqual(fitBox.width + 0.5);
  const pan = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    return pane.scrollWidth <= pane.clientWidth + 1;
  });
  expect(pan).toBe(true);
});

test("DEC 1049 switches xterm and the pane to and from the alternate buffer", async ({ page }) => {
  expect(await activeBufferType(page)).toBe("normal");
  await expect(page.locator(".term-fit")).toHaveAttribute("data-buffer", "normal");
  await page.evaluate(() => window.__fake.pushOut("\x1b[?1049h"));
  // xterm's own buffer type proves the escape reached xterm 6; the fit
  // dataset proves the app noticed the switch and refitted the frame.
  await expect.poll(() => activeBufferType(page)).toBe("alternate");
  await expect(page.locator(".term-fit")).toHaveAttribute("data-buffer", "alternate");
  await page.evaluate(() => window.__fake.pushOut("\x1b[?1049l"));
  await expect.poll(() => activeBufferType(page)).toBe("normal");
  await expect(page.locator(".term-fit")).toHaveAttribute("data-buffer", "normal");
});

test("a one-finger drag over the viewport scrolls the history", async ({ page }) => {
  await page.evaluate(() => {
    const rows: string[] = [];
    for (let i = 1; i <= 200; i += 1) {
      rows.push(`scroll-${String(i).padStart(3, "0")}`);
    }
    window.__fake.pushOut(rows.join("\r\n"));
  });
  await expect.poll(() => terminalText(page)).toContain("scroll-200");
  // Following the tail: the viewport sits on the bottom of the history.
  await expect
    .poll(async () => {
      const state = await scrollState(page);
      return state.baseY > 0 && state.viewportY === state.baseY;
    })
    .toBe(true);
  const before = await scrollState(page);

  const center = await paneCenter(page);
  await swipe(page, { x: center.x, y: center.y - 150 }, { x: center.x, y: center.y + 150 });

  // A downward drag reveals older lines: the viewport moves up the history.
  await expect
    .poll(async () => (await scrollState(page)).viewportY)
    .toBeLessThan(before.baseY);
});
