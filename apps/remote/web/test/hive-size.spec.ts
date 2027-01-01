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
  await page.evaluate(async () => {
    // The real list renderer, with the list not yet loaded: the hive shows.
    // A fresh host, not the live Graphs tab: the background sync keeps
    // repainting the live list whenever a reply lands, which would cover
    // the forced loading state mid-assertion.
    const specifier: string = "/src/graphs-list.ts";
    const { renderGraphsList } = (await import(specifier)) as unknown as {
      renderGraphsList(
        root: HTMLElement,
        items: unknown[],
        callbacks: { onOpen(): void },
        loaded: boolean,
      ): void;
    };
    const app = document.getElementById("app");
    if (!app) {
      throw new Error("no app root");
    }
    app.innerHTML = '<div id="test-graphs-host"></div>';
    const host = document.getElementById("test-graphs-host");
    if (!host) {
      throw new Error("no Graphs host");
    }
    renderGraphsList(host, [], { onOpen: () => {} }, false);
  });

  const hive = page.locator("#test-graphs-host .graphs-loading .hive-loading");
  await expect(hive).toBeVisible();
  const heading = await page.locator("#test-graphs-host .sessions-head h2").boundingBox();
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
    // The app loads the Files page stylesheet; this page does not.
    const cssSpecifier: string = "/src/shelf.css";
    await import(cssSpecifier);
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
    // The app loads the Files page stylesheet; this page does not.
    const cssSpecifier: string = "/src/shelf.css";
    await import(cssSpecifier);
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

// The empty shelf's comb runs from under the controls to the bottom of the
// viewport, at a phone's and a desktop's size, in the Files sheet and in the
// home's Files section. The page never scrolls because of it.
const SHELF_SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

for (const size of SHELF_SIZES) {
  test.describe(`the empty shelf at ${size.width} by ${size.height}`, () => {
    test.use({ viewport: size });

    test("the Files sheet's comb ends at the bottom of the screen, below its controls", async ({
      page,
    }) => {
      await page.goto("/fake.html");
      await page.evaluate(async () => {
        // The app loads the Files page stylesheet; this page does not.
        const cssSpecifier: string = "/src/shelf.css";
        await import(cssSpecifier);
        const sheetSpecifier: string = "/src/shelf.ts";
        const { ShelfSheet } = (await import(sheetSpecifier)) as unknown as {
          ShelfSheet: new (owner: Record<string, unknown>) => { open(parent: HTMLElement): void };
        };
        const host = document.createElement("div");
        host.id = "sized-sheet-host";
        document.body.append(host);
        new ShelfSheet({
          items: () => [],
          ensure: () => {},
          requestAll: () => {},
          markSeen: () => {},
          blobUrl: () => null,
          blob: () => null,
          isYours: () => false,
          onDelete: null,
          onClosed: () => {},
        }).open(host);
      });

      const hive = page.locator("#sized-sheet-host .shelf-hive");
      const status = page.locator('#sized-sheet-host .shelf-hive [role="status"]');
      await expect(status).toHaveText("No files on this shelf yet.");
      const viewport = page.viewportSize();
      const box = await hive.boundingBox();
      const controls = await page.locator("#sized-sheet-host .shelf-toolbar").boundingBox();
      const label = await status.boundingBox();
      expect(viewport).not.toBeNull();
      expect(box).not.toBeNull();
      expect(controls).not.toBeNull();
      expect(label).not.toBeNull();
      if (viewport && box && controls && label) {
        expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThanOrEqual(1);
        expect(box.y).toBeGreaterThanOrEqual(controls.y + controls.height);
        expect(box.height).toBeGreaterThanOrEqual(320);
        // The status line sits at the comb's bottom left.
        expect(label.x - box.x).toBeLessThan(24);
        expect(box.y + box.height - (label.y + label.height)).toBeLessThan(24);
      }
      const scrollable = await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>("#sized-sheet-host .sheet");
        return sheet ? sheet.scrollHeight - sheet.clientHeight : 0;
      });
      expect(scrollable).toBeLessThanOrEqual(0);
      await noSidewaysScroll(page);
    });

    test("the home's empty Files section runs its comb to the bottom; the footer is below the fold", async ({
      page,
    }) => {
      await page.goto("/fake.html");
      await page.evaluate(async () => {
        // The app's main.ts loads the Files page's stylesheet; this page does not.
        const cssSpecifier: string = "/src/shelf.css";
        await import(cssSpecifier);
        const shelfSpecifier: string = "/src/shelf-page.ts";
        const { ShelfPage } = (await import(shelfSpecifier)) as unknown as {
          ShelfPage: new (owner: Record<string, unknown>) => { mount(host: HTMLElement): void };
        };
        const root = document.getElementById("app");
        if (!root) {
          throw new Error("no app root");
        }
        // The home's real markup: a header, the sessions main, the Files pane.
        root.innerHTML =
          '<header style="height:var(--topbar-h,4rem)"></header>' +
          '<main class="sessions"><div class="swipe-panes" data-pane="files">' +
          '<section class="swipe-pane" id="home-pane-files" aria-label="Files"><div id="home-files-host"></div></section>' +
          "</div></main><footer>Footer</footer>";
        const host = document.getElementById("home-files-host");
        if (!host) {
          throw new Error("no Files host");
        }
        new ShelfPage({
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
        }).mount(host);
      });

      const viewport = page.viewportSize();
      const hive = page.locator("#home-files-host .shelf-hive .hive-loading");
      await expect(hive).toBeVisible();
      const box = await hive.boundingBox();
      const footer = await page.locator("footer").first().boundingBox();
      expect(viewport).not.toBeNull();
      expect(box).not.toBeNull();
      expect(footer).not.toBeNull();
      if (viewport && box && footer) {
        expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThanOrEqual(1);
        expect(box.height).toBeGreaterThanOrEqual(320);
        expect(footer.y).toBeGreaterThanOrEqual(viewport.height - 1);
      }
      await noSidewaysScroll(page);
    });

    test("the session's Files pane runs its comb to the bottom; the page never scrolls", async ({
      page,
    }) => {
      await mountSessionFilesPane(page);
      const viewport = page.viewportSize();
      const hive = page.locator("#pane-files-list .shelf-hive .hive-loading");
      await expect(hive).toBeVisible();
      const box = await hive.boundingBox();
      expect(viewport).not.toBeNull();
      expect(box).not.toBeNull();
      if (viewport && box) {
        expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThanOrEqual(1);
        expect(box.height).toBeGreaterThanOrEqual(320);
      }
      const scrolls = await page.evaluate(
        () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
      );
      expect(scrolls).toBeLessThanOrEqual(0);
      await noSidewaysScroll(page);
    });

    test("the session's Files pane keeps the comb under an upload row, which sits above it", async ({
      page,
    }) => {
      await mountSessionFilesPane(page);
      // A tray row stands in for an upload in progress; it is appended, so
      // nothing re-renders the tray and the row stays for the measurement.
      await page.evaluate(() => {
        const tray = document.querySelector<HTMLElement>("#pane-files-list #upload-tray");
        if (!tray) {
          throw new Error("no upload tray");
        }
        tray.hidden = false;
        const row = document.createElement("div");
        row.style.height = "40px";
        tray.append(row);
      });
      const hive = page.locator("#pane-files-list .shelf-hive .hive-loading");
      await expect(hive).toBeVisible();
      const tray = await page.locator("#pane-files-list #upload-tray").boundingBox();
      const box = await hive.boundingBox();
      const viewport = page.viewportSize();
      expect(tray).not.toBeNull();
      expect(box).not.toBeNull();
      expect(viewport).not.toBeNull();
      if (tray && box && viewport) {
        expect(tray.y + tray.height).toBeLessThanOrEqual(box.y + 1);
        expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThanOrEqual(1);
        expect(box.height).toBeGreaterThanOrEqual(320);
      }
    });
  });
}

// Mounts the real session swipe view with its Files tab open and an empty
// shelf page in the Files pane, as a phone or desktop session shows it.
async function mountSessionFilesPane(page: Page): Promise<void> {
  await page.goto("/fake.html");
  await page.evaluate(async () => {
    // The app's main.ts loads the Files page's stylesheet; this page does not.
    const cssSpecifier: string = "/src/shelf.css";
    await import(cssSpecifier);
    const paneSpecifier: string = "/src/session-graphs-pane.ts";
    const shelfSpecifier: string = "/src/shelf-page.ts";
    const pane = (await import(paneSpecifier)) as unknown as {
      SessionGraphsPane: new (callbacks: Record<string, unknown>) => {
        setPane(pane: string): void;
        mount(root: HTMLElement): { filesHost: HTMLElement };
      };
    };
    const shelf = (await import(shelfSpecifier)) as unknown as {
      ShelfPage: new (owner: Record<string, unknown>) => { mount(host: HTMLElement): void };
    };
    const root = document.createElement("div");
    root.id = "session-files-host";
    // The session view alone on the page, so its own 100dvh frames the test.
    document.body.replaceChildren(root);
    const sessionPanes = new pane.SessionGraphsPane({
      onGraphsRequest: () => {},
      onPaneChange: () => {},
      onBack: () => {},
      onClose: () => {},
      isFilesAvailable: () => true,
    });
    // Choosing the pane before mount: mount paints the chosen pane as shown.
    sessionPanes.setPane("files");
    const hosts = sessionPanes.mount(root);
    new shelf.ShelfPage({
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
    }).mount(hosts.filesHost);
  });
}
