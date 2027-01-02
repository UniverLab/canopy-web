// SPDX-License-Identifier: Apache-2.0
// The computer Settings screen: inside the shared top bar and side column
// on a neutral background, commands in a field with a morphing copy icon,
// no swipe tip, a confirming Forget this browser, push-failure guidance
// and the Keyboard section in its tab and installed-app variants.
import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1716x900", width: 1716, height: 900 },
  { label: "2560x1080", width: 2560, height: 1080 },
] as const;

async function openSettings(page: Page, query = ""): Promise<void> {
  await page.goto(`/fake.html${query}`);
  await expect(page.locator("main.sessions")).toBeVisible();
  await expect(page.locator(".desktop-frame")).toBeVisible();
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-view")).toBeVisible();
}

/** A clipboard the copy buttons accept, recording what was copied. */
async function acceptClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __copied: string[] }).__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          (window as unknown as { __copied: string[] }).__copied.push(text);
        },
      },
      configurable: true,
    });
  });
}

/** The push browser whose subscribe fails with `message`; brave when asked. */
async function failingPush(page: Page, message: string, brave: boolean): Promise<void> {
  await page.addInitScript(
    ({ message, brave }: { message: string; brave: boolean }) => {
      if (brave) {
        Object.defineProperty(navigator, "brave", { value: {}, configurable: true });
      }
      const worker = {
        async register(_script: string, opts?: { scope?: string }) {
          return {
            scope: opts?.scope ?? "/",
            active: { state: "activated" },
            pushManager: {
              getSubscription: async () => null,
              subscribe: async () => {
                throw new Error(message);
              },
            },
            unregister: async () => true,
          };
        },
        async getRegistration() {
          return undefined;
        },
        async getRegistrations() {
          return [];
        },
      };
      Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
    },
    { message, brave },
  );
}

/** The installed app: display-mode standalone matches. */
async function installedApp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = ((query: string) => {
      if (query === "(display-mode: standalone)") {
        return { matches: true, media: query } as unknown as MediaQueryList;
      }
      return real(query);
    }) as typeof window.matchMedia;
  });
}

for (const viewport of VIEWPORTS) {
  test(`settings sits in the frame on a neutral background at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator("#home-pane-overview")).toBeVisible();
    await expect(page.locator(".desktop-frame")).toBeVisible();
    const overviewLeft = await page.evaluate(
      () => document.querySelector("#home-pane-overview")?.getBoundingClientRect().left ?? -1,
    );
    await page.locator("#settings-open").click();
    await expect(page.locator("#settings-view")).toBeVisible();
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".desktop-column")).toBeVisible();
    await expect(page.locator("footer.look-colophon")).toHaveCount(0);
    const metrics = await page.evaluate(() => {
      const col = document.querySelector("#desktop-column-host") as HTMLElement;
      const main = document.querySelector("main.settings-main") as HTMLElement;
      const settings = document.querySelector("main.settings-main .settings") as HTMLElement;
      const toggle = document.querySelector(".push-head #push-toggle") as HTMLElement | null;
      const colRect = col.getBoundingClientRect();
      const mainRect = main.getBoundingClientRect();
      const rect = settings.getBoundingClientRect();
      return {
        background: getComputedStyle(main).backgroundColor,
        mainLeftGap: Math.abs(mainRect.left - colRect.right),
        mainRightGap: Math.abs(window.innerWidth - mainRect.right),
        width: rect.width,
        left: rect.left,
        toggleBorder: toggle ? getComputedStyle(toggle).borderTopWidth : null,
        toggleBg: toggle ? getComputedStyle(toggle).backgroundColor : null,
        pushText: document.querySelector(".push-row")?.textContent ?? "",
      };
    });
    expect(metrics.background).toBe("rgb(5, 5, 5)");
    expect(metrics.mainLeftGap).toBeLessThanOrEqual(1);
    expect(metrics.mainRightGap).toBeLessThanOrEqual(1);
    expect(metrics.width).toBeLessThanOrEqual(760.5);
    expect(Math.abs(metrics.left - overviewLeft)).toBeLessThanOrEqual(1);
    if (metrics.toggleBorder !== null) {
      expect(metrics.toggleBorder).toBe("0px");
      expect(metrics.toggleBg).toBe("rgba(0, 0, 0, 0)");
      expect(metrics.pushText).not.toMatch(/Notifications\s+Off/);
    }
    const standalone = await page.evaluate(
      () => window.matchMedia("(min-width: 1024px) and (pointer: fine)").matches,
    );
    expect(standalone).toBe(true);
  });

  test(`a command copies with a morphing icon at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await acceptClipboard(page);
    await openSettings(page);
    const button = page.locator(".copy-field-btn").first();
    await expect(button).toBeVisible();
    const icon = page.locator("[data-copy-icon]").first();
    await button.click();
    await expect(icon).toHaveAttribute("data-icon", "check");
    await expect(page.locator('[data-ai-status="0"]')).toHaveText("Copied");
    const copied = await page.evaluate(
      () => (window as unknown as { __copied: string[] }).__copied,
    );
    expect(copied.slice(-1)).toEqual(["canopy remote mcp oauth read"]);
    await expect(icon).toHaveAttribute("data-icon", "copy", { timeout: 5000 });
  });

  test(`no swipe tip, and Forget this browser confirms at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openSettings(page);
    await expect(page.locator("#settings-swipe-tip")).toHaveCount(0);
    await expect(page.locator('section[aria-label="Swipe tip"]')).toHaveCount(0);
    await expect(page.locator("#settings-forget")).toContainText("Forget this browser");
    await page.locator("#settings-forget").click();
    const sheet = page.locator('[data-sheet="forget-browser"]');
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("Forget this browser?");
    for (const word of ["keys", "hosts", "graphs", "files", "sign-out"]) {
      await expect(sheet).toContainText(word);
    }
    await page.locator("#forget-cancel").click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("#settings-view")).toBeVisible();
    await page.route("**/auth/logout", (route) =>
      route.fulfill({ status: 200, contentType: "text/plain", body: "" }),
    );
    await page.locator("#settings-forget").click();
    await page.locator("#forget-confirm").click();
    await expect(page.locator("main.signin")).toBeVisible();
  });

  test(`the Brave push failure names the privacy setting at ${viewport.label}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await context.grantPermissions(["notifications"]);
    await failingPush(page, "push service error: sender id", true);
    await openSettings(page);
    await page.locator("#push-toggle").click();
    const note = page.locator(".push-row .push-note[role='status']");
    await expect(note).toContainText("brave://settings/privacy");
    await expect(note).toContainText("Use Google services for push messaging");
    await expect(note).toContainText("restart the browser");
  });

  test(`a generic push failure names the failure at ${viewport.label}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await context.grantPermissions(["notifications"]);
    await failingPush(page, "boom-500", false);
    await openSettings(page);
    await page.locator("#push-toggle").click();
    const note = page.locator(".push-row .push-note[role='status']");
    await expect(note).toContainText("boom-500");
    await expect(note).toContainText("Could not register for push notifications");
    await expect(note).toContainText("Check browser notification settings and try again.");
  });

  test(`the Keyboard section lists the tab keys at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openSettings(page);
    const keyboard = page.locator("#settings-keyboard");
    await expect(keyboard).toBeVisible();
    await expect(keyboard).toHaveAttribute("data-mode", "tab");
    for (const keys of ["Alt+N", "Ctrl+Shift+C", "Ctrl+V", "Shift+Enter", "Ctrl+C", "Escape"]) {
      await expect(keyboard.locator("kbd", { hasText: keys })).toHaveCount(1);
    }
    const keys = await keyboard.locator("kbd").allTextContents();
    expect(keys).not.toContain("Ctrl+N");
  });

  test(`the Keyboard section lists the installed keys at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await installedApp(page);
    await openSettings(page);
    const keyboard = page.locator("#settings-keyboard");
    await expect(keyboard).toHaveAttribute("data-mode", "app");
    await expect(keyboard.locator("kbd", { hasText: "Ctrl+N" })).toHaveCount(1);
    const keys = await keyboard.locator("kbd").allTextContents();
    expect(keys).not.toContain("Alt+N");
  });
}

test("scrolling Settings to the end keeps the top bar and side column still", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await openSettings(page);
  const result = await page.evaluate(() => {
    const bar = document.querySelector(".topbar") as HTMLElement;
    const col = document.querySelector("#desktop-column-host") as HTMLElement;
    const main = document.querySelector("main.settings-main") as HTMLElement;
    const beforeBar = bar.getBoundingClientRect();
    const beforeCol = col.getBoundingClientRect();
    main.scrollTop = main.scrollHeight;
    const afterBar = bar.getBoundingClientRect();
    const afterCol = col.getBoundingClientRect();
    return {
      scrolled: main.scrollTop,
      scrollable: main.scrollHeight > main.clientHeight,
      windowScrollY: window.scrollY,
      barTopDiff: Math.abs(afterBar.top - beforeBar.top),
      barBottomDiff: Math.abs(afterBar.bottom - beforeBar.bottom),
      colTopDiff: Math.abs(afterCol.top - beforeCol.top),
      colBottomDiff: Math.abs(afterCol.bottom - beforeCol.bottom),
    };
  });
  expect(result.scrollable).toBe(true);
  expect(result.scrolled).toBeGreaterThan(0);
  expect(result.windowScrollY).toBe(0);
  expect(result.barTopDiff).toBeLessThanOrEqual(1);
  expect(result.barBottomDiff).toBeLessThanOrEqual(1);
  expect(result.colTopDiff).toBeLessThanOrEqual(1);
  expect(result.colBottomDiff).toBeLessThanOrEqual(1);
});

test("Keyboard shortcuts use two columns at 720px+ and one column below", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettings(page);
  const wide = await page.evaluate(() => {
    const section = document.querySelector("#settings-keyboard") as HTMLElement;
    const list = document.querySelector("#settings-keyboard .keyboard-list") as HTMLElement;
    return {
      width: section.getBoundingClientRect().width,
      cols: getComputedStyle(list).gridTemplateColumns.trim().split(/\s+/).length,
    };
  });
  expect(wide.width).toBeGreaterThanOrEqual(720);
  expect(wide.cols).toBe(2);

  await page.setViewportSize({ width: 1024, height: 800 });
  const narrow = await page.evaluate(() => {
    const section = document.querySelector("#settings-keyboard") as HTMLElement;
    const list = document.querySelector("#settings-keyboard .keyboard-list") as HTMLElement;
    return {
      width: section.getBoundingClientRect().width,
      cols: getComputedStyle(list).gridTemplateColumns.trim().split(/\s+/).length,
    };
  });
  expect(narrow.width).toBeLessThan(720);
  expect(narrow.cols).toBe(1);
});

test("the gear mark dot stays hidden in the computer layout", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator("#settings-open")).toBeVisible();
  const gearMark = page.locator("#settings-open .gear-mark");
  await expect(gearMark).toHaveCount(1);
  await expect(gearMark).toBeHidden();
});
