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
  // overlay goes with the gesture, and the graphs list paints. The
  // gesture starts in the panes themselves, never on the chrome above.
  const from = await center(page, "#session-pane-h");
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

  // The session tab returns without swiping; Escape skips Files outright.
  await page.locator("#pane-tab-session").click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#pane-tab-graphs")).toBeVisible();
  await page.locator("#pane-tab-files").click();
  await expect(page.locator("#files-pane")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#session-pane-h")).toBeFocused();
});

test("the header row fits 360px with every control visible", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  // The host pushes a shelf file two seconds after attach, widening the
  // Files tab with its badge: measure the settled row, not the narrow one.
  await expect(page.locator("#pane-files-badge")).toHaveText("1");
  const chrome = page.locator(".session-chrome");
  await expect(chrome).toBeVisible();
  for (const sel of [
    "#session-menu",
    "#session-back",
    "#session-close",
    "#pane-tab-session",
    "#pane-tab-graphs",
    "#pane-tab-files",
  ]) {
    await expect(page.locator(sel)).toBeVisible();
  }
  // One shared row, nothing cut: the title ellipsizes instead.
  const overflow = await chrome.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const titleOverflow = await page
    .locator(".session-chrome .session-title")
    .evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(titleOverflow).toBeLessThanOrEqual(1);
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
    for (const sel of [".session-chrome", ".term-controls", ".keybar"]) {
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

test("returning from graphs keeps the terminal mounted and shows old text before the snapshot", async ({
  page,
}) => {
  // No trailing newline: the marker sits on the active cursor line so a
  // snapshot replacement must reset the buffer, not only clear scrollback.
  const marker = "stale-before-graphs-marker";
  await page.evaluate((text) => window.__fake.pushOut(text), marker);
  await expect
    .poll(() => page.evaluate(() => window.__fake.bufferState?.()?.rows.join("\n") ?? ""))
    .toContain(marker);

  // Remember the live terminal node and xterm instance before leaving the pane.
  await page.evaluate(() => {
    const host = document.querySelector(".term-host") as (HTMLElement & { __xterm?: unknown }) | null;
    (window as unknown as { __keptTermHost?: HTMLElement | null; __keptXterm?: unknown }).__keptTermHost =
      host;
    (window as unknown as { __keptXterm?: unknown }).__keptXterm = host?.__xterm;
    window.__fake.clearSent();
  });

  // Hide the session pane: one detach, terminal DOM stays in place.
  await page.locator("#pane-tab-graphs").click();
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();
  await expect.poll(async () => detachCount(await sentFrames(page))).toBe(1);
  expect(attachCount(await sentFrames(page))).toBe(0);

  const whileHidden = await page.evaluate(() => {
    const w = window as unknown as { __keptTermHost?: HTMLElement | null; __keptXterm?: unknown };
    const host = document.querySelector(".term-host") as (HTMLElement & { __xterm?: unknown }) | null;
    return { sameHost: host === w.__keptTermHost, sameXterm: host?.__xterm === w.__keptXterm };
  });
  expect(whileHidden).toEqual({ sameHost: true, sameXterm: true });

  // Return to the session pane and inspect synchronously before the coalesced
  // attach timer fires: the old buffer is already visible and no attach went out.
  const preSnapshot = await page.evaluate(() => {
    const w = window as unknown as { __keptTermHost?: HTMLElement | null; __keptXterm?: unknown };
    document.querySelector<HTMLElement>("#pane-tab-session")?.click();
    const host = document.querySelector(".term-host") as (HTMLElement & { __xterm?: unknown }) | null;
    const sessionPane = document.querySelector<HTMLElement>("#session-pane");
    const rows = window.__fake.bufferState?.()?.rows.join("\n") ?? "";
    const attaches = window.__fake
      .sent()
      .filter((frame) => (frame as { t?: string }).t === "attach").length;
    return {
      hidden: sessionPane?.hidden ?? true,
      sameHost: host === w.__keptTermHost,
      sameXterm: host?.__xterm === w.__keptXterm,
      rows,
      attaches,
    };
  });
  expect(preSnapshot.hidden).toBe(false);
  expect(preSnapshot.sameHost).toBe(true);
  expect(preSnapshot.sameXterm).toBe(true);
  expect(preSnapshot.rows).toContain(marker);
  expect(preSnapshot.attaches).toBe(0);

  // Once the attach fires, the fresh snapshot replaces the stale buffer:
  // one detach and one attach total for the round trip.
  await expect.poll(async () => attachCount(await sentFrames(page))).toBe(1);
  expect(detachCount(await sentFrames(page))).toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.__fake.bufferState?.()?.rows.join("\n") ?? ""))
    .toContain("hello from the host");
  await expect
    .poll(() => page.evaluate(() => window.__fake.bufferState?.()?.rows.join("\n") ?? ""))
    .not.toContain(marker);
});

test("a horizontal swipe starting on the terminal switches panes both ways", async ({
  page,
}) => {
  // The gesture starts inside the terminal the thumb is already on.
  const term = await center(page, ".term-pane");
  await swipe(page, term, { x: term.x - 150, y: term.y });
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();

  // And back from the graphs list.
  const back = await center(page, ".graph-row >> nth=0");
  await swipe(page, back, { x: back.x + 150, y: back.y });
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#graphs-pane")).toBeHidden();
});

test("the pane follows the finger and springs back when abandoned", async ({ page }) => {
  const term = await center(page, ".term-pane");
  // The panes rest inside the padded session view: home is wherever the
  // pane sits before the gesture, not the viewport edge.
  const home = await page
    .locator("#session-pane")
    .evaluate((node) => node.getBoundingClientRect().x);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: term.x, y: term.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: term.x - 60, y: term.y, id: 1 }],
    });
    await page.waitForTimeout(60);
    const shifted = await page
      .locator("#session-pane")
      .evaluate((node) => node.getBoundingClientRect().x);
    expect(shifted).toBeLessThan(-5);
    // Back to the start and lift: no switch, the pane rests at home.
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: term.x, y: term.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach().catch(() => {});
  }
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#graphs-pane")).toBeHidden();
  await expect
    .poll(() =>
      page.locator("#session-pane").evaluate((node) => node.getBoundingClientRect().x),
    )
    .toBe(home);
});

test("a vertical drag over the terminal scrolls, never switches", async ({ page }) => {
  await page.evaluate(() => {
    const rows: string[] = [];
    for (let i = 1; i <= 200; i += 1) {
      rows.push(`scroll-${String(i).padStart(3, "0")}`);
    }
    window.__fake.pushOut(rows.join("\r\n"));
  });
  await expect
    .poll(() => page.evaluate(() => window.__fake.bufferState?.()?.baseY ?? 0))
    .toBeGreaterThan(50);
  const baseY = await page.evaluate(() => window.__fake.bufferState?.()?.baseY ?? 0);

  const term = await center(page, ".term-pane");
  await swipe(page, term, { x: term.x, y: term.y + 200 });
  // The history scrolled down to older lines; the pane never moved.
  await expect
    .poll(() => page.evaluate(() => window.__fake.bufferState?.()?.viewportY ?? baseY))
    .toBeLessThan(baseY - 5);
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#graphs-pane")).toBeHidden();
});

test("a wide terminal pans sideways, switching only at its edge", async ({ page }) => {
  // Force pan room the fitted terminal never has on its own.
  await page.evaluate(() => {
    const fit = document.querySelector(".term-fit") as HTMLElement | null;
    if (!fit) {
      throw new Error("no .term-fit");
    }
    fit.style.width = "800px";
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const pane = document.querySelector(".term-pane") as HTMLElement;
        return pane.scrollWidth - pane.clientWidth;
      }),
    )
    .toBeGreaterThan(1);
  await page.evaluate(() => {
    (document.querySelector(".term-pane") as HTMLElement).scrollLeft = 0;
  });

  // Room to pan: the terminal slides under the finger, the pane stays.
  const term = await center(page, ".term-pane");
  await swipe(page, term, { x: term.x - 150, y: term.y });
  await expect
    .poll(() => page.evaluate(() => (document.querySelector(".term-pane") as HTMLElement).scrollLeft))
    .toBeGreaterThan(0);
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#graphs-pane")).toBeHidden();

  // At the pan edge there is nowhere left to go: the swipe switches.
  await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    pane.scrollLeft = pane.scrollWidth - pane.clientWidth;
  });
  const edge = await center(page, ".term-pane");
  await swipe(page, edge, { x: edge.x - 150, y: edge.y });
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();
});
