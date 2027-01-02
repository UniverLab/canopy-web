// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The web build is served from the relay Worker via its [assets] binding, on
// the same origin as the WebSocket. The CSP values mirror
// apps/remote/worker/src/protocol.ts; the exact text is covered by the
// unit tests (worker/test/headers.test.ts, web/test/headers-file.test.ts).
const CSP_PREFIX = "default-src 'self'; connect-src 'self' wss://";
const HEADERS: Array<[string, string]> = [
  ["content-security-policy", CSP_PREFIX],
  ["referrer-policy", "no-referrer"],
  ["x-content-type-options", "nosniff"],
];

test("serves the app on / with the shared security headers", async ({
  page,
}) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  for (const [name, value] of HEADERS) {
    const header = response?.headers()[name];
    expect(header, `missing header ${name}`).toBeTruthy();
    expect(header).toContain(value);
  }
  // The Worker serves /, not the asset alone: the agent Link header rides
  // on the document the scanner reads.
  const link = response?.headers()["link"] ?? "";
  expect(link).toContain('</llms.txt>; rel="describedby"');
  expect(link).toContain('</.well-known/api-catalog>; rel="api-catalog"');
  await expect(page.locator("#app")).toBeAttached();
  await expect(page).toHaveTitle("Sign in · Canopy remote");
});

test("answers / with markdown when asked", async ({ request }) => {
  const response = await request.get("/", { headers: { accept: "text/markdown" } });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/markdown");
  const body = await response.text();
  expect(body).toContain("Canopy remote");
  expect(body).toContain("end to end");
});

test("falls back to the app on /pair", async ({ page }) => {
  const response = await page.goto("/pair");
  expect(response?.status()).toBe(200);
  const html = await page.content();
  expect(html).toContain('<div id="app">');
  await expect(page).toHaveTitle("Sign in · Canopy remote");
});

test("falls back to the app on a guest link", async ({ page }) => {
  const response = await page.goto("/g/7/0123456789abcdef");
  expect(response?.status()).toBe(200);
  const html = await page.content();
  expect(html).toContain('<div id="app">');
  await expect(page).toHaveTitle("Sign in · Canopy remote");
});

test("unknown_route_redirects_home", async ({ page }) => {
  // The Worker serves the shell for the extensionless probe, so the app
  // itself has to send the mistyped URL home — in this document, never
  // to the pairing form.
  const response = await page.goto("/does/not/exist");
  expect(response?.status()).toBe(200);
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: "the unknown path did not settle on home",
    })
    .toBe("/");
  await expect(page.locator("main.signin")).toBeVisible();
  await expect(page.locator("#pair-form")).toHaveCount(0);
  await expect(page).toHaveTitle("Sign in · Canopy remote");
});

test("answers /auth/me with 401 JSON without a session", async ({ request }) => {
  const response = await request.get("/auth/me");
  expect(response.status()).toBe(401);
  expect(response.headers()["content-type"]).toContain("application/json");
  expect(await response.json()).toEqual({ error: "unauthorized" });
});

test("landing_console_is_clean", async ({ page }) => {
  // U9: the signed-out landing used to log an expected-but-noisy 401 from
  // /auth/me plus a 404 for the implicit favicon. The client now skips
  // /auth/me without a session hint and the page ships its own icon, so
  // the landing loads clean. Per-page assertion only: nothing here
  // silences any other page.
  const errors: string[] = [];
  const failed: string[] = [];
  const authMe: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("requestfailed", (request) => {
    failed.push(request.url());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      failed.push(`${response.status()} ${response.url()}`);
    }
  });
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/auth/me") {
      authMe.push(request.url());
    }
  });
  await page.goto("/");
  await expect(page.locator("main.signin")).toBeVisible();
  await expect(page).toHaveTitle("Sign in · Canopy remote");
  await page.waitForLoadState("networkidle");
  expect(authMe).toEqual([]);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
  // The 404's source, pinned directly: the landing ships its own icon, so
  // no browser falls back to the implicit /favicon.ico the relay honestly
  // 404s. Headless Chrome never makes that implicit request, so without
  // this pin the fix would be headed-only and unguarded.
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
  const icon = await page.request.get("/favicon.svg");
  expect(icon.status()).toBe(200);
});

test("serves the installable manifest and its icons at their sizes", async ({
  page,
  request,
}) => {
  // The document links the manifest and names the theme for the OS.
  await page.goto("/");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    "#011d1c",
  );
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute(
    "content",
    "yes",
  );
  // The built dist/ serves the manifest with the app fields.
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.status()).toBe(200);
  const body = (await manifest.json()) as {
    name: string;
    short_name: string;
    start_url: string;
    scope: string;
    display: string;
    background_color: string;
    theme_color: string;
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };
  expect(body.name).toBe("Canopy Remote");
  expect(body.short_name).toBe("Remote");
  expect(body.start_url).toBe("/");
  expect(body.scope).toBe("/");
  expect(body.display).toBe("standalone");
  expect(body.background_color).toBe("#011d1c");
  expect(body.theme_color).toBe("#011d1c");
  expect(body.icons).toContainEqual({ src: "/favicon.svg", sizes: "any", type: "image/svg+xml" });
  // iOS ignores the manifest and installs this instead of the tab favicon.
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/icons/icon-192-maskable.png",
  );
  // The full-bleed PNGs are "any"; the padded ones are "maskable", so the
  // launcher fills its shape with air around the mark instead of cropping
  // a giant hexagon.
  for (const size of [192, 512]) {
    const icon = body.icons.find(
      (entry) => entry.sizes === `${size}x${size}` && entry.purpose !== "maskable",
    );
    expect(icon?.type).toBe("image/png");
    expect(icon?.purpose, icon?.src).toBe("any");
    const maskable = body.icons.find(
      (entry) => entry.sizes === `${size}x${size}` && entry.purpose === "maskable",
    );
    expect(maskable?.type).toBe("image/png");
    const response = await request.get(maskable?.src ?? "");
    expect(response.status(), maskable?.src).toBe(200);
    const bytes = await response.body();
    expect(bytes.subarray(1, 4).toString(), maskable?.src).toBe("PNG");
    expect(bytes.readUInt32BE(16), `${maskable?.src} width`).toBe(size);
    expect(bytes.readUInt32BE(20), `${maskable?.src} height`).toBe(size);
    const plain = await request.get(icon?.src ?? "");
    expect(plain.status(), icon?.src).toBe(200);
  }
});

test("serves robots.txt as static text that keeps crawlers out", async ({
  request,
}) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/plain");
  const body = await response.text();
  expect(body).toContain("User-agent: *");
  expect(body).toContain("Disallow: /");
  expect(body).toContain("Content-Signal: search=no, ai-input=no, ai-train=no");
});

test("serves the discovery files with their content types", async ({
  request,
}) => {
  const files: Array<[string, string]> = [
    ["/llms.txt", "text/plain"],
    ["/sitemap.xml", "application/xml"],
    ["/.well-known/api-catalog", "application/linkset+json"],
    ["/.well-known/ai-catalog.json", "application/json"],
    ["/.well-known/agent-skills/index.json", "application/json"],
    ["/.well-known/agent-skills/canopy-remote/SKILL.md", "text/markdown"],
  ];
  for (const [path, contentType] of files) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"], path).toContain(contentType);
  }
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain("<loc>https://remote.univerlab.org/</loc>");
});

test("answers unknown probes with 404 JSON, never the SPA", async ({
  request,
}) => {
  for (const path of ["/llms.txt/", "/sitemap.xml/", "/.well-known/other"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    expect(response.headers()["content-type"], path).toContain("application/json");
  }
});

test("answers a missing built asset with 404, not index.html", async ({
  request,
}) => {
  for (const path of ["/app.css", "/app.css/"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});

test("sign-in wears the header banner and a one-row colophon at 1280x900", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const refused: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      refused.push(message.text());
    }
  });
  await page.goto("/");
  // Unauthenticated, so the sign-in screen — with the header above it.
  await expect(page.locator("main.signin")).toBeVisible();
  const home = page.locator(".topbar #brand-home");
  await expect(home).toHaveAttribute("aria-label", "Canopy remote, home");
  // The SVG banner: one line group per art line, decorative with a
  // visually hidden label and the lowercase "remote" tag underneath.
  const banner = home.locator("svg.look-banner-header");
  await expect(banner).toHaveAttribute("aria-hidden", "true");
  await expect(home.locator(".look-banner-vh")).toHaveText("Canopy Remote");
  await expect(home.locator(".brand-remote-tag")).toHaveCount(0);
  await expect(home.locator(".look-banner-remote")).toBeAttached();
  await expect(banner).toHaveAttribute("shape-rendering", "crispEdges");
  await expect(home.locator(".look-banner-line")).toHaveCount(10);
  await expect(page.locator(".topbar a[href*='univerlab.org/canopy']")).toHaveCount(0);
  await expect(page.locator("main.signin .look-banner")).toHaveCount(0);
  // About 145 px tall at desktop width, from the viewBox's 1:2 cells.
  // Wait for the shared banner sheet before measuring: a one-shot
  // boundingBox can catch the pre-CSS layout under a loaded server.
  await expect(banner).toHaveCSS("width", "436px");
  await expect
    .poll(async () => (await banner.boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(139);
  await expect
    .poll(async () => (await banner.boundingBox())?.height ?? 0)
    .toBeLessThanOrEqual(151);
  // The teal gradient survives the relay's CSP: the ink is a `fill`
  // presentation attribute (or banner.css), never an inline style. A
  // refused load would log here.
  const inks = await page
    .locator(".topbar .look-banner-line")
    .evaluateAll((groups) => groups.map((group) => getComputedStyle(group).fill));
  expect(inks).toHaveLength(10);
  expect(inks[0]).toBe("rgb(82, 255, 246)");
  expect(inks[9]).toBe("rgb(0, 102, 97)");
  expect(refused.filter((text) => text.includes("Content Security Policy"))).toEqual([]);
  const footerReport = await page.evaluate(() => {
    const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const nav = document.querySelector<HTMLElement>("footer.look-colophon .colophon-col");
    const links = [...document.querySelectorAll<HTMLElement>("footer.look-colophon nav a")];
    const seal = document.querySelector<HTMLElement>("footer.look-colophon a.seal");
    const sealBox = seal?.getBoundingClientRect();
    return {
      rootSize,
      columnGap: nav ? parseFloat(getComputedStyle(nav).columnGap) : 0,
      tops: links.map((link) => link.offsetTop),
      heights: links.map((link) => link.getBoundingClientRect().height),
      generated: links.flatMap((link) =>
        ["::before", "::after"].map((pseudo) => getComputedStyle(link, pseudo).content),
      ),
      sealHref: seal?.getAttribute("href") ?? null,
      sealHeight: sealBox?.height ?? 0,
    };
  });
  expect(footerReport.tops).toHaveLength(5);
  expect(new Set(footerReport.tops).size).toBe(1);
  expect(footerReport.columnGap).toBeCloseTo(1.275 * footerReport.rootSize, 1);
  expect(footerReport.sealHref).toBe("https://github.com/UniverLab/univerlab");
  expect(footerReport.sealHeight).toBeGreaterThanOrEqual(32);
  for (const height of footerReport.heights) {
    expect(height).toBeGreaterThanOrEqual(32);
  }
  for (const content of footerReport.generated) {
    expect(content).not.toContain("·");
  }
});

test("sign-in never scrolls sideways at 390x844", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("main.signin")).toBeVisible();
  const boxes = await page
    .locator("footer.look-colophon nav a")
    .evaluateAll((links) =>
      links.map((link) => {
        const box = link.getBoundingClientRect();
        return { left: box.left, right: box.right, height: box.height };
      }),
    );
  expect(boxes).toHaveLength(5);
  for (const box of boxes) {
    expect(box.left).toBeGreaterThanOrEqual(-1);
    expect(box.right).toBeLessThanOrEqual(391);
    expect(box.height).toBeGreaterThanOrEqual(32);
  }
  const width = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    view: window.innerWidth,
  }));
  expect(width.scroll).toBeLessThanOrEqual(width.view);
});

test("the graph editor paints under the relay's real CSP on /editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const refused: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      refused.push(message.text());
    }
  });
  const response = await page.goto("/editor");
  expect(response?.status()).toBe(200);
  const csp = response?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("style-src 'self'");
  await expect(page.locator("#editor")).toHaveAttribute("data-ready", "true", {
    timeout: 20_000,
  });

  // Wire spec → agent by ports, the way the editor.spec.ts scenarios do.
  await page.locator('[data-blank="agent"]').click();
  const nodes = page.locator("#editor-canvas g.node");
  await nodes.nth(0).locator("[data-output]").click();
  await nodes.nth(2).locator("[data-input]").click();
  await page.locator('#editor-chooser [data-cond="pass"]').click();
  await expect(page.locator("#editor-canvas g.edge")).toHaveCount(1);

  // The editor ships its paint in a stylesheet, never an inline <style>;
  // the count below holds the no-inline rule (inline styles on the remote
  // are xterm's exception alone).
  await expect(page.locator("style")).toHaveCount(0);
  const paint = await page.evaluate(() => {
    const of = (selector: string, property: string): string => {
      const element = document.querySelector(selector);
      return element === null ? "missing" : getComputedStyle(element)[property as "stroke"];
    };
    return {
      edge: of("#editor-canvas .edge-line", "stroke"),
      box: of("#editor-canvas .node-box", "fill"),
      stage: of("#editor-stage", "backgroundColor"),
      toolbar: of(".editor-toolbar", "display"),
    };
  });
  expect(paint.edge).toBe("rgb(0, 169, 160)");
  expect(paint.box).toBe("rgb(12, 20, 22)");
  expect(paint.stage).toBe("rgb(4, 17, 15)");
  expect(paint.toolbar).toBe("flex");
  expect(refused.filter((text) => text.includes("Content Security Policy"))).toEqual([]);
});
