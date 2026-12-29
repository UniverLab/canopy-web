// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The computer layout keeps the header on one row: the brand at the left,
// the account group (the gear, the account chip and the bell) at the right.
// The hosts screen is the account-only header (no host chip, no
// Disconnect), the same opening the sign-out walk uses.

test("account_chip_aligns_with_header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html?screen=hosts");
  await expect(page.locator("#host-list")).toBeVisible();
  await expect(page.locator(".topbar #account")).toBeVisible();
  await expect(page.locator(".topbar #settings-open")).toBeVisible();
  // Box widths depend on the loaded mono face (graphs visual.spec.ts).
  await page.evaluate(() => document.fonts.ready);

  // Premise: the hosts header carries the account group at the right.
  await expect(page.locator(".topbar #conn-disconnect")).toHaveCount(0);
  await expect(page.locator(".topbar #metrics-strip")).toHaveCount(0);

  const measured = await page.evaluate(() => {
    const inner = document.querySelector(".topbar-inner") as HTMLElement;
    const account = document.querySelector(".topbar #account") as HTMLElement;
    const brand = document.querySelector(".topbar #brand-home") as HTMLElement;
    const innerBox = inner.getBoundingClientRect();
    const gear = document.querySelector(".topbar #settings-open") as HTMLElement;
    const accountBox = account.getBoundingClientRect();
    const gearBox = gear.getBoundingClientRect();
    // The right group: the gear beside the account chip (and the bell), one box.
    // The owner's notification bell rides the same row (the fake
    // host wires the notification centre like the real entry point).
    const bell = document.querySelector(".topbar #notif-bell") as HTMLElement | null;
    const boxes = [gearBox, accountBox, ...(bell === null ? [] : [bell.getBoundingClientRect()])];
    const chipBox = {
      left: Math.min(...boxes.map((box) => box.left)),
      right: Math.max(...boxes.map((box) => box.right)),
      top: Math.min(...boxes.map((box) => box.top)),
      bottom: Math.max(...boxes.map((box) => box.bottom)),
    };
    const brandBox = brand.getBoundingClientRect();
    return {
      view: window.innerWidth,
      inner: { left: innerBox.left, right: innerBox.right, top: innerBox.top, bottom: innerBox.bottom },
      chip: { left: chipBox.left, right: chipBox.right, top: chipBox.top, bottom: chipBox.bottom },
      brandRight: brandBox.right,
    };
  });
  process.stdout.write(`account-chip boxes at 1280x800: ${JSON.stringify(measured)}\n`);

  // One row: the controls sit beside the brand, sharing its band.
  expect(measured.chip.left).toBeGreaterThanOrEqual(measured.brandRight);
  expect(
    Math.min(measured.chip.bottom, measured.inner.bottom) -
      Math.max(measured.chip.top, measured.inner.top),
  ).toBeGreaterThan(0);

  // Fully inside the content max-width container (.topbar-inner).
  expect(measured.chip.left).toBeGreaterThanOrEqual(measured.inner.left - 1);
  expect(measured.chip.right).toBeLessThanOrEqual(measured.inner.right + 1);
  expect(measured.chip.top).toBeGreaterThanOrEqual(measured.inner.top - 1);
  expect(measured.chip.bottom).toBeLessThanOrEqual(measured.inner.bottom + 1);
});
