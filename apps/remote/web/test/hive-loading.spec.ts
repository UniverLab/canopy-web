// SPDX-License-Identifier: Apache-2.0
// The tactile loading hive on a phone: the stage renders full-bleed on
// #011d1c, a tap sends a visible ripple across the comb, and the quiet
// secondary status line stays readable without overflowing the viewport.
// Reduced motion keeps the comb static (no automaton stepping), so the
// before/after tap pixels only ever differ by the tap's own fade.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

interface ProbeHive {
  setStatus(detail: string): void;
  destroy(): void;
}

interface ProbeHiveModule {
  mountHiveLoading(
    host: HTMLElement,
    opts: { initialStatus: string; mode: "connecting" },
  ): ProbeHive;
}

async function mountHive(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // A non-literal specifier: the page resolves it through vite dev at
    // runtime, and typecheck does not try to resolve it.
    const specifier: string = "/src/hive-loading.ts";
    const { mountHiveLoading } = (await import(specifier)) as unknown as ProbeHiveModule;
    const host = document.createElement("div");
    host.id = "hive-probe";
    host.style.cssText = "position:fixed;inset:0;z-index:9999;";
    document.body.appendChild(host);
    const handle = mountHiveLoading(host, { initialStatus: "Connecting", mode: "connecting" });
    (window as unknown as { __hive: ProbeHive }).__hive = handle;
  });
}

test("loading hive renders full-bleed, ripples on tap, keeps status readable", async ({
  page,
}) => {
  await page.goto("/fake.html");
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Listen before mounting: the mount starts the asset fetch, and a fast
  // response can land before a listener attached after it has returned.
  const celdas = page.waitForResponse((response) => response.url().includes("celdas.json"));
  await mountHive(page);
  // The asset fetch and the sliced label decode settle before the tap.
  await celdas;

  // Full-bleed: the stage covers the phone viewport on the deep surface.
  // Polled, not slept-then-read: under a loaded full-suite run the style
  // and layout settle can land after any fixed timeout, which flakes the
  // single-shot read down to the min-height fallback.
  await expect
    .poll(async () => {
      const box = await page.locator("#hive-probe .hive-loading").boundingBox();
      return box !== null && box.width >= 389 && box.height >= 840;
    })
    .toBe(true);
  const bg = await page.evaluate(
    () => getComputedStyle(document.querySelector("#hive-probe .hive-loading") as HTMLElement).backgroundColor,
  );
  expect(bg).toBe("rgb(1, 29, 28)");

  // A tap ripples: the lit layer is blank before, lit after.
  const lit = page.locator("#hive-probe .hive-canvases canvas").nth(1);
  const before = await lit.screenshot();
  await page.mouse.click(195, 422);
  await page.waitForTimeout(150);
  const after = await lit.screenshot();
  expect(after.equals(before)).toBe(false);

  // The quiet line stays truthful and readable, even when it runs long.
  const status = page.locator("#hive-probe .hive-status");
  await expect(status).toHaveText("Connecting");
  await expect(status).toHaveAttribute("role", "status");
  await page.evaluate(() => {
    const handle = (window as unknown as { __hive: ProbeHive }).__hive;
    handle.setStatus("retrying (3) — waiting for the host to answer over the relay");
  });
  await expect(status).toHaveText(/retrying \(3\)/);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
