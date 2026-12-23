// SPDX-License-Identifier: Apache-2.0
// The signed-out home's story in a real browser, at the four sizes the spec
// names: no horizontal overflow, and the sign-in button never over the
// phone's Approve button while the approval card is on screen.
import { expect, test } from "@playwright/test";

const VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 667 },
  { width: 390, height: 844 },
  { width: 412, height: 730 },
  { width: 412, height: 780 },
  { width: 1280, height: 760 },
];

// The first screen holds the whole home: the sign-in button and the scene bar
// must lie inside the viewport, and the page must not scroll.
const FIRST_SCREEN_VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 667 },
  { width: 390, height: 844 },
  { width: 412, height: 780 },
  { width: 1280, height: 760 },
];

// The sizes where the whole story must fit the stage in every scene, with
// reduced motion on and off: the phone, the monitor and the approval card are
// never cut off, and no typed line overlaps the next.
const FIT_VIEWPORTS = FIRST_SCREEN_VIEWPORTS;
/** The stage's bottom fade: the approval card must end above it. */
const FOOT_ROOM = 24;
/** The approval card's width over the screen's: (170 - 2 x 11) / 170. */
const CARD_OF_SCREEN = 148 / 170;
/** The phone glass's width over its photo's. */
const GLASS_OF_PHOTO = 382 / 832;
/** Sub-pixel slack for rounding in layout measurements. */
const EDGE = 0.5;

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

interface Geometry {
  stage: Rect;
  device: Rect | null;
  ask: Rect | null;
  buttons: Rect[];
  cardOverflow: number;
  streetPhoto: Rect | null;
  rows: Rect[];
}

/** Rects of the stage, the device, the approval card and the typed lines. */
function measureStory(): Geometry {
  const rect = (el: Element | null): Rect | null => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  };
  const stage = rect(document.querySelector("[data-story-stage]")) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  // Rows not yet out are display:none (no boxes); only rendered, typed rows count.
  const rows = [...document.querySelectorAll(".home-story-term > div")]
    .filter((el) => (el.textContent ?? "").trim() !== "" && el.getClientRects().length > 0)
    .map((el) => rect(el))
    .filter((r): r is Rect => r !== null);
  return {
    stage,
    device: rect(document.querySelector("[data-story-device]")),
    ask: rect(document.querySelector(".home-story-ask")),
    buttons: [...document.querySelectorAll(".home-story-ask i")]
      .map((el) => rect(el))
      .filter((r): r is Rect => r !== null),
    cardOverflow: [...document.querySelectorAll(".home-story-ask, .home-story-ask i")].reduce(
      (worst, el) => Math.max(worst, el.scrollWidth - el.clientWidth),
      0,
    ),
    // The street photo, the one scene 2 sits on.
    streetPhoto: rect(document.querySelectorAll(".home-story-photo")[1] ?? null),
    rows,
  };
}

function expectInside(inner: Rect | null, outer: Rect, label: string): void {
  expect(inner, `${label} is rendered`).not.toBeNull();
  expect(inner?.top ?? -1, `${label} top`).toBeGreaterThanOrEqual(outer.top - EDGE);
  expect(inner?.bottom ?? 1e9, `${label} bottom`).toBeLessThanOrEqual(outer.bottom + EDGE);
  expect(inner?.left ?? -1, `${label} left`).toBeGreaterThanOrEqual(outer.left - EDGE);
  expect(inner?.right ?? 1e9, `${label} right`).toBeLessThanOrEqual(outer.right + EDGE);
}

for (const viewport of FIRST_SCREEN_VIEWPORTS) {
  test(`fits sign-in and the scene bar in the first screen at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/fake.html?screen=signin");
    const cta = page.locator("#signin-go");
    const bar = page.locator(".home-story-bar");
    await expect(cta).toBeVisible();
    await expect(bar).toBeVisible();
    // The page is scrollable (the end section follows), but the controls are
    // seen at the top: no scroll has moved them, and the story keeps a real
    // height rather than being squeezed by the section below it.
    const seen = await page.evaluate(() => ({
      scrollY: window.scrollY,
      storyHeight: document.querySelector(".home-story")?.getBoundingClientRect().height ?? 0,
    }));
    expect(seen.scrollY).toBe(0);
    expect(seen.storyHeight).toBeGreaterThanOrEqual(200);
    for (const box of [await cta.boundingBox(), await bar.boundingBox()]) {
      expect(box).not.toBeNull();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height);
    }
  });
}

test("keeps the header as the page banner, outside main", async ({ page }) => {
  await page.goto("/fake.html?screen=signin");
  await expect(page.getByRole("banner")).toBeVisible();
  await expect(page.locator("main .topbar")).toHaveCount(0);
});

// The headline rides just under the banner: a small padding, not an empty
// band of flat veil colour. Narrow screens only — on wide screens the text
// sits centred beside the photo by design.
for (const viewport of FIRST_SCREEN_VIEWPORTS.filter(({ width }) => width < 900)) {
  test(`keeps the headline close under the banner at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/fake.html?screen=signin");
    await expect(page.locator("[data-story-stage]")).toBeVisible();
    const gap = await page.evaluate(() => {
      const header = document.querySelector(".topbar")?.getBoundingClientRect();
      const beats = [...document.querySelectorAll<HTMLElement>("[data-story-beat]")];
      const seen = beats.find((el) => parseFloat(getComputedStyle(el).opacity) > 0.5);
      const beat = seen?.getBoundingClientRect();
      return beat && header ? beat.top - header.bottom : null;
    });
    expect(gap).not.toBeNull();
    expect(gap ?? -1).toBeGreaterThanOrEqual(0);
    expect(gap ?? 999).toBeLessThanOrEqual(48);
  });
}

for (const viewport of VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`has no horizontal overflow at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/fake.html?screen=signin");
    await expect(page.locator("[data-story-stage]")).toBeVisible();
    const overflow = await page.evaluate(() => {
      const el = document.scrollingElement ?? document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

// 412x730 is not one of the fit sizes below, so it keeps the older check that
// sign-in never covers the phone's Approve button.
test("keeps sign-in off the phone's Approve button at 412x730", async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 730 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/fake.html?screen=signin");
  // Scene 2 ("An agent needs you.") seeks to the approval card and holds it.
  await page.locator('[data-story-segment="2"]').click();
  const approve = page.locator(".home-story-ask i").first();
  await expect(approve).toBeVisible();
  const cta = page.locator("#signin-go");
  await expect(cta).toBeVisible();
  const a = await approve.boundingBox();
  const b = await cta.boundingBox();
  const stage = await page.locator("[data-story-stage]").boundingBox();
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  expect(stage).not.toBeNull();
  // The device intentionally runs under the stage's foot fade on short
  // screens (the stage clips it), so only the stage-visible slice of the
  // Approve button can meet the sign-in button, which sits below the stage.
  const ax0 = Math.max(a?.x ?? 0, stage?.x ?? 0);
  const ay0 = Math.max(a?.y ?? 0, stage?.y ?? 0);
  const ax1 = Math.min((a?.x ?? 0) + (a?.width ?? 0), (stage?.x ?? 0) + (stage?.width ?? 0));
  const ay1 = Math.min((a?.y ?? 0) + (a?.height ?? 0), (stage?.y ?? 0) + (stage?.height ?? 0));
  const overlaps =
    ax0 < ax1 &&
    ay0 < ay1 &&
    ax0 < (b?.x ?? 0) + (b?.width ?? 0) &&
    (b?.x ?? 0) < ax1 &&
    ay0 < (b?.y ?? 0) + (b?.height ?? 0) &&
    (b?.y ?? 0) < ay1;
  expect(overlaps).toBe(false);
});

for (const viewport of FIT_VIEWPORTS) {
  for (const reducedMotion of [true, false]) {
    const size = `${viewport.width}x${viewport.height}`;
    const motion = reducedMotion ? "reduced motion" : "motion";

    test(`fits the phone, the monitor and the approval card in every scene at ${size}, ${motion}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: reducedMotion ? "reduce" : "no-preference" });
      await page.goto("/fake.html?screen=signin");
      await expect(page.locator("[data-story-stage]")).toBeVisible();
      // With motion on the story plays from the start, so pause the clock to
      // hold each scene still. Under reduced motion it already starts paused.
      if (!reducedMotion) {
        await page.locator("[data-story-play]").click();
      }
      for (let scene = 0; scene < 6; scene++) {
        await page.locator(`[data-story-segment="${scene}"]`).click();
        const where = `scene ${scene} at ${size}, ${motion}`;
        if (scene === 2) {
          await expect(page.locator(".home-story-ask i").first()).toBeVisible();
        }
        const geo = await page.evaluate(measureStory);
        expectInside(geo.device, geo.stage, `device in ${where}`);
        if (scene === 2) {
          expectInside(geo.ask, geo.stage, `approval card in ${where}`);
          expect(geo.ask?.bottom ?? 1e9, `approval card clears the foot in ${where}`).toBeLessThanOrEqual(
            geo.stage.bottom - FOOT_ROOM + EDGE,
          );
          // Whole on the phone's screen too, which clips what overflows it.
          const screen = geo.device as Rect;
          expectInside(geo.ask, screen, `approval card on the screen in ${where}`);
          expect(geo.buttons, `both answers in ${where}`).toHaveLength(2);
          for (const button of geo.buttons) expectInside(button, geo.ask as Rect, `answer in ${where}`);
          expect(geo.cardOverflow, `card text fits its boxes in ${where}`).toBeLessThanOrEqual(0);
          // One group: the same proportions at every size.
          const glass = screen.right - screen.left;
          const card = (geo.ask?.right ?? 0) - (geo.ask?.left ?? 0);
          const photo = (geo.streetPhoto?.right ?? 0) - (geo.streetPhoto?.left ?? 0);
          expect(card / glass, `card to screen in ${where}`).toBeCloseTo(CARD_OF_SCREEN, 2);
          expect(glass / photo, `screen to photo in ${where}`).toBeCloseTo(GLASS_OF_PHOTO, 2);
        }
        for (let i = 1; i < geo.rows.length; i++) {
          const above = geo.rows[i - 1];
          const below = geo.rows[i];
          expect(above?.bottom ?? 1e9, `typed line ${i} clears line ${i - 1} in ${where}`).toBeLessThanOrEqual(
            (below?.top ?? -1) + EDGE,
          );
        }
      }
    });
  }
}

test("shows each scene as a still image in the bar under reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/fake.html?screen=signin");
  const stills = page.locator(".home-story-segment .home-story-still");
  await expect(stills).toHaveCount(6);
  await expect(stills.first()).toBeVisible();
  await expect(page.locator(".home-story-segment i").first()).toBeHidden();
});
