// SPDX-License-Identifier: Apache-2.0
// The living hive's size at a phone's 390 by 844 pixels: the Graphs list's
// loading hive runs from under its heading to the bottom of the screen, and
// the home's connecting stage takes the area below the header with the
// footer below the fold. Neither makes the page scroll sideways.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

// The hive never scrolls the page sideways. Vertical scroll is allowed: the
// footer sits below the fold by design, and the hive's own box is asserted.
async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the Graphs loading hive fills the screen below its heading", async ({ page }) => {
  await page.goto("/fake.html");
  await page.locator('[data-tab="graphs"]').click();
  await page.evaluate(async () => {
    // The real list renderer, with the list not yet loaded: the hive shows.
    const specifier: string = "/src/graphs-list.ts";
    const { renderGraphsList } = (await import(specifier)) as unknown as {
      renderGraphsList(
        root: HTMLElement,
        items: unknown[],
        callbacks: { onOpen(): void; onReload(): void },
        loaded: boolean,
      ): void;
    };
    const host = document.getElementById("home-graphs-host");
    if (!host) {
      throw new Error("no Graphs host");
    }
    renderGraphsList(host, [], { onOpen: () => {}, onReload: () => {} }, false);
  });

  const hive = page.locator("#home-graphs-host .graphs-loading .hive-loading");
  await expect(hive).toBeVisible();
  const heading = await page.locator("#home-graphs-host .sessions-head h2").boundingBox();
  const box = await hive.boundingBox();
  expect(heading).not.toBeNull();
  expect(box).not.toBeNull();
  if (heading && box) {
    expect(box.y).toBeLessThanOrEqual(heading.y + heading.height + 24);
    expect(box.y + box.height).toBeGreaterThanOrEqual(844 - 24);
  }
  await noSidewaysScroll(page);
});

test("the connecting home takes the area below the header; the footer starts below the fold", async ({
  page,
}) => {
  await page.goto("/fake.html");
  await page.evaluate(async () => {
    // The real shell on an empty, not yet listed store: no tabs, one stage.
    const appSpecifier: string = "/src/app.ts";
    const sessionsSpecifier: string = "/src/sessions.ts";
    const app = (await import(appSpecifier)) as unknown as {
      createShell(root: HTMLElement, store: unknown, callbacks: unknown): {
        setLogin(login: string): void;
        setHostLabel(label: string): void;
        showSessions(): void;
      };
    };
    const { SessionStore } = (await import(sessionsSpecifier)) as unknown as { SessionStore: new () => unknown };
    const root = document.getElementById("app");
    if (!root) {
      throw new Error("no app root");
    }
    root.innerHTML = "";
    // Every callback is a no-op; the shell only needs them to exist.
    const callbacks = new Proxy({}, { get: () => () => true });
    const shell = app.createShell(root, new SessionStore(), callbacks);
    shell.setLogin("alice");
    shell.setHostLabel("desk");
    shell.showSessions();
  });

  const stage = page.locator("#offline-hive.home-stage .hive-loading");
  await expect(stage).toBeVisible();
  await expect(page.locator(".tab-switch")).toHaveCount(0);
  await expect(page.locator("#session-new")).toHaveCount(0);
  await expect(page.locator('#offline-hive [role="status"]')).toHaveText("Connecting to the host…");

  const box = await stage.boundingBox();
  const footer = await page.locator("footer").first().boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(box.y + box.height).toBeGreaterThanOrEqual(844 - 24);
    expect(box.height).toBeGreaterThanOrEqual(320);
  }
  if (footer) {
    expect(footer.y).toBeGreaterThanOrEqual(844 - 24);
  }
  await noSidewaysScroll(page);
});

test("an empty shelf shows the hive in the file grid's area, with its status line", async ({
  page,
}) => {
  await page.goto("/fake.html");
  await page.evaluate(async () => {
    const shelfSpecifier: string = "/src/shelf-page.ts";
    const { ShelfPage } = (await import(shelfSpecifier)) as unknown as {
      ShelfPage: new (owner: Record<string, unknown>) => { mount(host: HTMLElement): void };
    };
    const host = document.createElement("div");
    host.id = "empty-shelf-host";
    document.body.append(host);
    const owner = {
      items: () => [],
      ensure: () => {},
      requestAll: () => {},
      markSeen: () => {},
      blobUrl: () => null,
      blob: () => null,
      isYours: () => false,
      onDelete: null,
      uploadEnabled: () => true,
      startUploads: () => {},
      uploadTarget: () => null,
    };
    new ShelfPage(owner).mount(host);
  });

  const stage = page.locator("#empty-shelf-host .shelf-hive .hive-loading");
  await expect(stage).toBeVisible();
  await expect(page.locator('#empty-shelf-host .shelf-hive [role="status"]')).toHaveText(
    "No files on this shelf yet.",
  );
  await expect(page.locator("#empty-shelf-host .shelf-upload")).toBeVisible();
  const box = await stage.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(box.height).toBeGreaterThanOrEqual(320);
  }
  await noSidewaysScroll(page);
});

test("an empty Files sheet shows the same comb with its status line", async ({ page }) => {
  await page.goto("/fake.html");
  await page.evaluate(async () => {
    const sheetSpecifier: string = "/src/shelf.ts";
    const { ShelfSheet } = (await import(sheetSpecifier)) as unknown as {
      ShelfSheet: new (owner: Record<string, unknown>) => { open(parent: HTMLElement): void };
    };
    const host = document.createElement("div");
    host.id = "empty-sheet-host";
    document.body.append(host);
    const owner = {
      items: () => [],
      ensure: () => {},
      requestAll: () => {},
      markSeen: () => {},
      blobUrl: () => null,
      blob: () => null,
      isYours: () => false,
      onDelete: null,
      onClosed: () => {},
    };
    new ShelfSheet(owner).open(host);
  });

  const stage = page.locator("#empty-sheet-host .shelf-hive .hive-loading");
  await expect(stage).toBeVisible();
  await expect(page.locator('#empty-sheet-host .shelf-hive [role="status"]')).toHaveText(
    "No files on this shelf yet.",
  );
  const box = await stage.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(box.height).toBeGreaterThanOrEqual(320);
  }
  await noSidewaysScroll(page);
});
