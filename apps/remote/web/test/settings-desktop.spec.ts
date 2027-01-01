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
    await openSettings(page);
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".desktop-column")).toBeVisible();
    const background = await page.evaluate(
      () => getComputedStyle(document.querySelector("main.settings-main") as HTMLElement).backgroundColor,
    );
    expect(background).toBe("rgb(5, 5, 5)");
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
