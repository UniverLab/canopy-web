// SPDX-License-Identifier: Apache-2.0
// Swiping between the session and graphs panes at 390x844: the
// onboarding shows once, a left swipe lands on the graphs pane and
// detaches the session, a right swipe comes back and re-attaches it,
// so exactly one attach is ever live. Escape returns too.
import { expect, test, type Page } from "@playwright/test";

test.use({ hasTouch: true });

interface Point {
  x: number;
  y: number;
}

async function center(page: Page, selector: string): Promise<Point> {
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`no box for ${selector}`);
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// One finger from `from` to `to` through CDP touch events: a fast swipe
// (two moves, 30 ms apart) stays well under the 500 ms swipe budget.
async function swipe(page: Page, from: Point, to: Point): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (const step of [0.5, 1]) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: from.x + (to.x - from.x) * step, y: from.y + (to.y - from.y) * step, id: 1 },
        ],
      });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach().catch(() => {});
  }
}

function sentFrames(page: Page): Promise<unknown[]> {
  return page.evaluate(() => window.__fake.sent());
}

function attachCount(frames: unknown[]): number {
  return frames.filter((frame) => (frame as { t?: string }).t === "attach").length;
}

function detachCount(frames: unknown[]): number {
  return frames.filter((frame) => (frame as { t?: string }).t === "detach").length;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
  await expect(page.locator("#session-pane")).toBeVisible();
});

test("onboarding shows once, swipes switch panes and move the attach", async ({ page }) => {
  // First run teaches the gesture.
  await expect(page.locator("#swipe-onboard")).toBeVisible();
  await expect(page.locator("#swipe-onboard")).toContainText("Swipe to graphs");

  await page.evaluate(() => window.__fake.clearSent());

  // A left swipe lands on the graphs pane: the session detaches, the
  // overlay goes with the gesture, and the graphs list paints.
  const from = await center(page, "#session-menu");
  await swipe(page, from, { x: from.x - 150, y: from.y });
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();
  await expect(page.locator("#swipe-onboard")).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("canopy.swipe.onboarded")))
    .toBe("1");
  await expect.poll(() => page.locator(".graph-row").count()).toBe(5);
  await expect
    .poll(async () => detachCount(await sentFrames(page)))
    .toBe(1);
  // Exactly one attach ever went out: the visible session only.
  expect(attachCount(await sentFrames(page))).toBe(0);

  // A right swipe comes back: one fresh attach for the visible session.
  const back = await center(page, ".graph-row >> nth=0");
  await swipe(page, back, { x: back.x + 150, y: back.y });
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#graphs-pane")).toBeHidden();
  await expect
    .poll(async () => attachCount(await sentFrames(page)))
    .toBe(1);
  await expect(page.locator("#session-pane-h")).toBeFocused();

  // A reload never shows the overlay again.
  await page.reload();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#swipe-onboard")).toBeHidden();
});

test("the tabs and Escape switch panes without swiping", async ({ page }) => {
  await page.evaluate(() => window.__fake.clearSent());
  await expect(page.locator("#swipe-onboard")).toBeVisible();

  // The graphs tab offers the same switch for non-swipers.
  await page.locator("#pane-tab-graphs").click();
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect
    .poll(async () => detachCount(await sentFrames(page)))
    .toBe(1);

  // The onboarding stays until a swipe or Skip: tabs never retire it.
  await expect(page.locator("#swipe-onboard")).toBeVisible();
  await page.locator("#swipe-skip").click();
  await expect(page.locator("#swipe-onboard")).toBeHidden();

  // Escape returns to the previous pane with focus on its heading.
  await page.locator("#swipe-edge").click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#pane-tab-graphs")).toBeVisible();
  await page.locator("#pane-tab-graphs").click();
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#session-pane-h")).toBeFocused();
});

function onboardingOverlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const issues: string[] = [];
    const card = document.querySelector(".swipe-onboard-card");
    const skip = document.querySelector("#swipe-skip");
    if (!card || !skip) {
      return ["missing .swipe-onboard-card or #swipe-skip"];
    }
    const cardBox = card.getBoundingClientRect();
    const skipBox = skip.getBoundingClientRect();
    if (cardBox.width === 0 || cardBox.height === 0) {
      issues.push("empty .swipe-onboard-card");
    }
    if (skipBox.width === 0 || skipBox.height === 0) {
      issues.push("empty #swipe-skip");
    }
    const cardBg = getComputedStyle(card).backgroundColor;
    if (cardBg === "transparent" || cardBg === "rgba(0, 0, 0, 0)") {
      issues.push("transparent .swipe-onboard-card background");
    }
    const inViewport = (box: DOMRect): boolean =>
      box.left >= -0.5 &&
      box.top >= -0.5 &&
      box.right <= window.innerWidth + 0.5 &&
      box.bottom <= window.innerHeight + 0.5;
    if (!inViewport(cardBox)) {
      issues.push("card clipped outside viewport");
    }
    if (!inViewport(skipBox)) {
      issues.push("skip clipped outside viewport");
    }
    const overlaps = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    for (const sel of [".swipe-chrome", ".session-bar", ".term-size", ".term-controls", ".keybar"]) {
      const el = document.querySelector(sel);
      if (!el) {
        issues.push(`missing ${sel}`);
        continue;
      }
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) {
        issues.push(`empty ${sel}`);
        continue;
      }
      if (overlaps(cardBox, box)) {
        issues.push(`card overlaps ${sel}`);
      }
    }
    const stage = document.querySelector(".term-stage");
    if (stage) {
      const box = stage.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && overlaps(cardBox, box)) {
        issues.push("card overlaps .term-stage");
      }
    }
    for (const el of document.querySelectorAll("button, input")) {
      if (card.contains(el)) {
        continue;
      }
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) {
        continue;
      }
      if (overlaps(cardBox, box)) {
        issues.push(`card overlaps ${el.tagName.toLowerCase()}#${el.id || el.className}`);
      }
      if (overlaps(skipBox, box)) {
        issues.push(`skip overlaps ${el.tagName.toLowerCase()}#${el.id || el.className}`);
      }
    }
    return issues;
  });
}

test("onboarding covers no controls at 360px portrait or landscape and Skip persists", async ({
  page,
}) => {
  for (const viewport of [
    { width: 360, height: 640 },
    { width: 640, height: 360 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(page.locator(".swipe-onboard-card")).toBeVisible();
    await expect(page.locator("#swipe-skip")).toBeVisible();
    await expect
      .poll(() => onboardingOverlaps(page), {
        message: `onboarding overlaps at ${viewport.width}x${viewport.height}`,
      })
      .toEqual([]);
  }

  await page.locator("#swipe-skip").click();
  await expect(page.locator("#swipe-onboard")).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("canopy.swipe.onboarded")))
    .toBe("1");

  await page.reload();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#swipe-onboard")).toBeHidden();
});
