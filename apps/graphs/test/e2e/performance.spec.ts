// SPDX-License-Identifier: Apache-2.0
/**
 * The catalogue home must not freeze after the text paints: at 4x CPU
 * throttle on a 390x844 phone, no long task above 250 ms in the 6 s
 * after load. (The header honeycomb used to build all 3696 cell sprites
 * up front — a 1121 ms task under this same throttle — and now builds
 * each sprite on first draw with the label map sliced off the hot path.)
 *
 * Long-task durations are wall clock, so a busy machine can deschedule
 * the renderer and make one task look long. The verdict therefore takes
 * the longest task of each of three fresh loads and asserts the median of
 * those three maxima. Work that is heavy on every load still fails; one
 * preempted load cannot. A negative control proves the check still fails
 * on a page that does real work on load.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

declare global {
  interface Window {
    __longtasks?: number[];
  }
}

const LOADS = 3;
const LIMIT_MS = 250;

/**
 * Loads "/" on a fresh page at 4x throttle and returns the longest long
 * task recorded in the 6 s after load (0 when there was none). `setup`
 * runs as an extra init script, after the observer is installed.
 */
async function longestTaskOnLoad(page: Page, setup?: () => void): Promise<number> {
  await page.setViewportSize({ width: 390, height: 844 });
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.addInitScript(() => {
    window.__longtasks = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__longtasks?.push(entry.duration);
      }
    });
    observer.observe({ entryTypes: ["longtask"] });
  });
  if (setup !== undefined) {
    await page.addInitScript(setup);
  }

  await page.goto("/", { waitUntil: "load" });
  await page.waitForTimeout(6000);

  // The honeycomb really mounted: without it a quiet trace proves nothing.
  const fondo = await page.evaluate(() => {
    const host = document.getElementById("fondo");
    const canvas = host?.querySelector("canvas");
    return {
      canvas: canvas !== undefined && canvas !== null,
      sized: canvas === null || canvas === undefined ? false : canvas.clientWidth > 0,
    };
  });
  expect(fondo.canvas).toBe(true);
  expect(fondo.sized).toBe(true);

  const tasks = await page.evaluate(() => window.__longtasks ?? []);
  return tasks.length === 0 ? 0 : Math.max(...tasks);
}

/** Runs LOADS fresh loads, each on its own page, and returns the maxima. */
async function longestTaskPerLoad(
  context: BrowserContext,
  setup?: () => void,
): Promise<number[]> {
  const maxima: number[] = [];
  for (let i = 0; i < LOADS; i += 1) {
    const page = await context.newPage();
    try {
      maxima.push(await longestTaskOnLoad(page, setup));
    } finally {
      await page.close();
    }
  }
  return maxima;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

test.setTimeout(120_000);

test("home has no long task above 250 ms at 4x throttle", async ({ context }) => {
  const maxima = await longestTaskPerLoad(context);
  expect(median(maxima), JSON.stringify(maxima)).toBeLessThanOrEqual(LIMIT_MS);
});

test("a page that does 1 s of work on load fails the check", async ({ context }) => {
  const maxima = await longestTaskPerLoad(context, () => {
    // Test-only control: a busy loop on load, never part of the product.
    window.addEventListener("DOMContentLoaded", () => {
      const end = performance.now() + 1000;
      while (performance.now() < end) {
        // spin
      }
    });
  });
  expect(median(maxima), JSON.stringify(maxima)).toBeGreaterThan(LIMIT_MS);
});
