// SPDX-License-Identifier: Apache-2.0
// The computer layout loads lazily: on a phone-sized window with a
// coarse pointer, and on the guest page, the shell never requests the
// computer chunk — only the computer layout fetches it. The chunk's one
// identifying string names it; the main bundle never carries it.
import { expect, test, type Page, type Route } from "@playwright/test";
import { DESKTOP_MARKER } from "../src/desktop-lazy.js";

/** Every script or stylesheet URL the page requested, with each body by URL. */
interface ScriptLoads {
  urls: string[];
  bodies: Map<string, string>;
}

/** Record the requested script and stylesheet chunks while the page settles. */
async function watchScripts(page: Page): Promise<{ loads: ScriptLoads; settle: () => Promise<void> }> {
  const loads: ScriptLoads = { urls: [], bodies: new Map() };
  const pending: Promise<void>[] = [];
  page.on("request", (request) => {
    const kind = request.resourceType();
    if (kind === "script" || kind === "stylesheet") {
      loads.urls.push(request.url());
    }
  });
  page.on("response", (response) => {
    const kind = response.request().resourceType();
    if (kind === "script" || kind === "stylesheet") {
      pending.push(
        response
          .text()
          .then((body) => {
            loads.bodies.set(response.url(), body);
          })
          .catch(() => {}),
      );
    }
  });
  return {
    loads,
    settle: async () => {
      await page.waitForTimeout(500);
      await Promise.all(pending);
    },
  };
}

/** The requested chunk URLs whose response carried the computer marker. */
function markedUrls(loads: ScriptLoads): string[] {
  return loads.urls.filter((url) => loads.bodies.get(url)?.includes(DESKTOP_MARKER) === true);
}

/**
 * Requested URLs that belong to the computer layout: its dev modules
 * (`/src/desktop-*.ts`, session-desktop, session-bar, settings-keyboard,
 * terminal-search) or its built chunk, or any response carrying the
 * computer marker. The dev server fetches modules one by one, so a leak
 * through a single module (the key gate) shows here even when that
 * module's own body holds no marker.
 */
function desktopUrls(loads: ScriptLoads): string[] {
  return loads.urls.filter((url) => {
    if (loads.bodies.get(url)?.includes(DESKTOP_MARKER) === true) {
      return true;
    }
    const path = url.split("?")[0];
    const base = path.slice(path.lastIndexOf("/") + 1);
    // The loader, the shell and the skeleton ride the main bundle (in dev
    // they are separate module responses); everything else desktop- is lazy.
    if (/^(desktop-lazy|desktop-shell|desktop-skeleton)\./.test(base)) {
      return false;
    }
    return /^(desktop-|session-desktop|session-bar|settings-keyboard|terminal-search|home-desktop|settings-desktop)/.test(
      base,
    );
  });
}

test.describe("phone layout", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("never requests the computer chunk", async ({ page }) => {
    const { loads, settle } = await watchScripts(page);
    await page.goto("/fake.html");
    await expect(page.locator("main")).toBeVisible();
    await settle();
    expect(loads.urls.length).toBeGreaterThan(0);
    expect(desktopUrls(loads)).toEqual([]);
    await expect(page.locator(".desktop-frame")).toHaveCount(0);
  });
});

test.describe("guest page", () => {
  // A wide window with a fine pointer: the computer layout is up, but the
  // guest keeps the phone layout and must still never fetch its chunk
  // (its terminals must not warm the key gate either).
  test.use({ viewport: { width: 1280, height: 800 } });

  test("never requests the computer chunk", async ({ page }) => {
    const { loads, settle } = await watchScripts(page);
    await page.goto("/fake.html?screen=guest");
    await expect(page.locator("main")).toBeVisible();
    // Open the granted session: its terminal must not warm the key gate.
    await page.locator('[data-session="smoke"]').click();
    await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
    await settle();
    expect(loads.urls.length).toBeGreaterThan(0);
    expect(desktopUrls(loads)).toEqual([]);
    await expect(page.locator(".desktop-frame")).toHaveCount(0);
    await expect(page.locator(".desktop-column")).toHaveCount(0);
  });
});

test.describe("computer layout", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("frames the first paint, then hydrates the column", async ({ page }) => {
    // Hold the computer chunk in flight: the frame and the column
    // skeleton must already stand while its responses wait for release.
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    await page.route(
      (url) => url.pathname.endsWith(".js") || url.pathname.endsWith(".ts") || url.pathname.endsWith(".css"),
      async (route: Route) => {
        const response = await route.fetch();
        const body = await response.body().catch(() => null);
        if (body !== null && body.toString("utf8").includes(DESKTOP_MARKER)) {
          held += 1;
          await gate;
        }
        await route.fulfill({ response });
      },
    );
    const { loads } = await watchScripts(page);
    await page.goto("/fake.html", { waitUntil: "commit" });
    // The frame's space is reserved at the first paint, while the
    // computer chunk is still in flight: the host holds the column's
    // width, the empty skeleton nav is attached, the hydrated rail is
    // absent, and the gate proves the chunk was requested, not missing.
    await expect(page.locator(".desktop-frame")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator("#desktop-column-host")).toHaveCount(1);
    const hostWidth = await page
      .locator("#desktop-column-host")
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(hostWidth).toBeGreaterThan(200);
    await expect(page.locator(".desktop-column")).toHaveCount(1);
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toHaveCount(0);
    await expect.poll(() => held, { timeout: 10_000 }).toBeGreaterThan(0);
    // Release the chunk: the body keeps its text while it lands, and the
    // column hydrates after. No blank frame, no layout jump.
    release();
    const blankSamples: boolean[] = [];
    for (let i = 0; i < 30; i += 1) {
      blankSamples.push(await page.evaluate(() => document.body.innerText.trim().length === 0));
      if ((await page.locator('.desktop-column [data-rail-session="smoke"]').count()) > 0) {
        break;
      }
      await page.waitForTimeout(200);
    }
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible({ timeout: 10_000 });
    expect(blankSamples).toEqual(blankSamples.map(() => false));
    await expect(page.locator(".desktop-frame")).toBeVisible();
    // The chunk ships exactly one copy of the marker, and the main
    // bundle never carries it.
    const marked = markedUrls(loads);
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.length).toBeLessThan(loads.urls.length);
    expect(desktopUrls(loads).length).toBeGreaterThan(0);
  });

  test("settings opens over the painted home, never blank", async ({ page }) => {
    const { loads, settle } = await watchScripts(page);
    await page.goto("/fake.html");
    await expect(page.locator(".desktop-frame")).toBeVisible();
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    await settle();
    expect(markedUrls(loads).length).toBeGreaterThan(0);
    await page.locator(".topbar #settings-open").click();
    // The body keeps its text while Settings paints: no blank frame.
    const blankSamples: boolean[] = [];
    for (let i = 0; i < 20; i += 1) {
      blankSamples.push(await page.evaluate(() => document.body.innerText.trim().length === 0));
      if ((await page.locator("#settings-view").count()) > 0) {
        break;
      }
      await page.waitForTimeout(100);
    }
    await expect(page.locator("#settings-view")).toBeVisible();
    expect(blankSamples).toEqual(blankSamples.map(() => false));
    await expect(page.locator(".desktop-column")).toBeVisible();
  });
});
