// SPDX-License-Identifier: Apache-2.0
// Swiping between the session and graphs panes at 390x844: the swipe
// tutorial shows once on a touch screen, a left swipe lands on the graphs pane and
// detaches the session, a right swipe comes back and re-attaches it,
// so exactly one attach is ever live. Escape returns too.
import { expect, test, type Page } from "@playwright/test";
import { touchHold, touchRelease, touchSwipe } from "./touch-swipe.js";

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

// One finger from `from` to `to`, dispatched inside the page so no CDP
// roundtrip lands mid-gesture: the whole gesture stays far inside the
// swipe budget even on a loaded machine. The tests that watch the drag
// follow the finger hold and release it around their reads instead.
async function swipe(page: Page, from: Point, to: Point): Promise<void> {
  await touchSwipe(page, from, to);
}

// Real CDP touch events for the gestures whose assertion needs the browser's
// own pipeline: the tutorial listens for pointer events (which synthetic
// touch events never produce) and the wide terminal asserts the native pan.
async function cdpSwipe(page: Page, from: Point, to: Point): Promise<void> {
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
  // Most tests start past the tutorial; the tutorial tests clear the flag.
  await page.evaluate(() => localStorage.setItem("canopy.swipe.onboarded", "1"));
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
  await expect(page.locator("#session-pane")).toBeVisible();
  await settleTermPane(page);
});

// The swipe yields to a sideways pan while the terminal has pan room, so a
// swipe from the terminal first waits until the fitted terminal settles with
// no horizontal overflow: under load the first fit can leave transient room
// that would swallow the gesture instead of switching panes.
async function settleTermPane(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const pane = document.querySelector(".term-pane");
        return pane ? pane.scrollWidth - pane.clientWidth : 99;
      }),
    )
    .toBeLessThanOrEqual(1);
}

test("the tutorial shows once, swipes switch panes and move the attach", async ({ page }) => {
  // First run teaches the gesture.
  await page.evaluate(() => localStorage.removeItem("canopy.swipe.onboarded"));
  await page.reload();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#swipe-tutorial")).toBeVisible();
  await expect(page.locator("#swipe-tutorial")).toContainText("Swipe left to open graphs");

  await page.evaluate(() => window.__fake.clearSent());

  // A left swipe lands on the graphs pane: the session detaches, the
  // overlay goes with the gesture, and the graphs list paints. The
  // gesture starts in the panes themselves, never on the chrome above.
  // The tutorial answers pointer events, so this one swipe drives the
  // real pipeline; it carries no time budget and cannot flake on load.
  const from = await center(page, "#session-pane-h");
  await cdpSwipe(page, from, { x: from.x - 150, y: from.y });
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();
  await expect(page.locator("#swipe-tutorial")).toBeHidden();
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

  // A reload never shows the tutorial again.
  await page.reload();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#swipe-tutorial")).toBeHidden();
});

test("the tabs and Escape switch panes without swiping", async ({ page }) => {
  await page.evaluate(() => window.__fake.clearSent());

  // The graphs tab offers the same switch for non-swipers.
  await page.locator("#pane-tab-graphs").click();
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect
    .poll(async () => detachCount(await sentFrames(page)))
    .toBe(1);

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

test("the tutorial covers the screen at 360px portrait and landscape; a tap closes it for good", async ({
  page,
}) => {
  for (const viewport of [
    { width: 360, height: 640 },
    { width: 640, height: 360 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => localStorage.removeItem("canopy.swipe.onboarded"));
    await page.reload();
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    await page.locator('[data-session="smoke"]').click();
    const layer = page.locator("#swipe-tutorial");
    await expect(layer).toBeVisible();
    await expect(page.locator("#swipe-tutorial .swipe-tutorial-hand")).toBeVisible();
    await expect(page.locator("#swipe-tutorial .swipe-tutorial-text")).toBeVisible();
    const box = await layer.boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    await layer.click();
    await expect(layer).toBeHidden();
  }
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("canopy.swipe.onboarded")))
    .toBe("1");

  await page.reload();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect(page.locator("#swipe-tutorial")).toBeHidden();
});

for (const viewport of [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
]) {
  test(`the tutorial text sits above the icon row at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.evaluate(() => localStorage.removeItem("canopy.swipe.onboarded"));
    await page.reload();
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    await page.locator('[data-session="smoke"]').click();
    await expect(page.locator("#swipe-tutorial")).toBeVisible();
    // The guide's text lies inside the terminal stage and clears the icon row.
    await expect
      .poll(async () => {
        const stage = await page.locator(".term-stage").boundingBox();
        const text = await page.locator("#swipe-tutorial .swipe-tutorial-text").boundingBox();
        return stage !== null && text !== null && text.y >= stage.y;
      })
      .toBe(true);
    const stage = await page.locator(".term-stage").boundingBox();
    const text = await page.locator("#swipe-tutorial .swipe-tutorial-text").boundingBox();
    const controls = await page.locator(".term-controls").boundingBox();
    const keybar = await page.locator("#keybar").boundingBox();
    expect(stage).not.toBeNull();
    expect(text).not.toBeNull();
    expect(keybar).not.toBeNull();
    const textBottom = (text?.y ?? 0) + (text?.height ?? 0);
    expect(textBottom).toBeLessThanOrEqual((stage?.y ?? 0) + (stage?.height ?? 0));
    expect(textBottom).toBeLessThanOrEqual(controls?.y ?? keybar?.y ?? 0);
    expect(textBottom).toBeLessThanOrEqual(keybar?.y ?? 0);
  });
}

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
  await touchHold(page, term, { x: term.x - 60, y: term.y });
  await page.waitForTimeout(60);
  const shifted = await page
    .locator("#session-pane")
    .evaluate((node) => node.getBoundingClientRect().x);
  expect(shifted).toBeLessThan(-5);
  // Back to the start and lift: no switch, the pane rests at home.
  await touchRelease(page, term, [term]);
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
  await cdpSwipe(page, term, { x: term.x - 150, y: term.y });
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
  // The edge only holds while no refit moves it: confirm it is still the
  // edge right before the gesture reads the layout.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const pane = document.querySelector(".term-pane") as HTMLElement;
        return pane.scrollWidth - pane.clientWidth - pane.scrollLeft;
      }),
    )
    .toBeLessThanOrEqual(1);
  const edge = await center(page, ".term-pane");
  await swipe(page, edge, { x: edge.x - 150, y: edge.y });
  await expect(page.locator("#graphs-pane")).toBeVisible();
  await expect(page.locator("#session-pane")).toBeHidden();
});
