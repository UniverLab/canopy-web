// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The guest app against the fake host (?screen=guest): the grant the hub
// would enforce, played by fixtures — the list carries the granted subset,
// any other attach is forbidden, and the untrusted guest gets nothing.
// Inside a granted session the guest drives the owner's own terminal and
// key bar over the one shared stream.

async function guestOpen(page: import("@playwright/test").Page, id: string): Promise<void> {
  await page.evaluate((sessionId: string) => {
    const open = window.__fake.guestOpen;
    if (!open) {
      throw new Error("guest-only hook missing outside ?screen=guest");
    }
    open(sessionId);
  }, id);
}

async function terminalText(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

test("a trusted guest sees the granted session only", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  // The owner holds secret too; the grant does not cover it.
  await expect(page.locator('[data-session="secret"]')).toHaveCount(0);
  await expect(page.locator("#session-new")).toHaveCount(0);
});

test("a guest joins a granted session with the owner's terminal", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  await expect(page.locator("#keybar .key")).toHaveCount(12);
  // The terminal is the only text input: xterm's hidden textarea stands
  // alone in the view.
  await expect(page.locator("main.session-view textarea")).toHaveCount(1);
  await expect(page.locator(".xterm-helper-textarea")).toHaveCount(1);
  // The grant's boundary in the UI: no builder, no files, no new session,
  // and no attach surfaces of either source.
  await expect(page.locator("#term-builder")).toHaveCount(0);
  await expect(page.locator("#session-files")).toHaveCount(0);
  await expect(page.locator("#term-attach")).toHaveCount(0);
  await expect(page.locator("#term-attach-shelf")).toHaveCount(0);
  await expect(page.locator("#guest-exit")).toBeHidden();
});

test("a guest types and the shared stream answers, like the owner's", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator(".xterm-helper-textarea").press("l");
  await page.locator(".xterm-helper-textarea").press("s");
  await page.locator('#keybar .key[data-key="enter"]').click();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "bA==" });
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "cw==" });
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "DQ==" });
  // Whatever the host prints lands on the guest's terminal too: no
  // locking, one stream for the owner and every guest on the session.
  await page.evaluate(() => window.__fake.pushOut("live line\r\n"));
  await expect.poll(() => terminalText(page)).toContain("live line");
});

test("joining outside the grant fails closed with unauthorized", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await guestOpen(page, "secret");
  await expect(page.locator("#guest-notice")).toContainText("not shared with you");
  // Back on the list, whose rows are untouched.
  await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual(expect.objectContaining({ t: "attach", id: "secret" }));
  expect(sent).toContainEqual(expect.objectContaining({ t: "detach", id: "secret" }));
});

test("an untrusted guest sees nothing and cannot join", async ({ page }) => {
  await page.goto("/fake.html?screen=guest&grant=none");
  await expect(page.locator("p.empty")).toHaveText("No sessions shared with you.");
  await guestOpen(page, "smoke");
  await expect(page.locator("#guest-notice")).toContainText("not shared with you");
  await expect(page.locator("[data-session]")).toHaveCount(0);
});

test("screenshots the guest list next to the owner list", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("guest-list.png") });
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("owner-list.png") });
});

test("screenshots a guest inside a granted session", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  await page.screenshot({ path: testInfo.outputPath("guest-session.png") });
});

// A guest link without #invite= (or a code the relay refused) lands on
// the invite form: one labelled field tied to its hint and its error,
// checked against the code format, sent in the canonical form.
const TEST_SECRET = "K7Q3HM9P2XACDEFGHJKMNPQRST";
const TEST_DOTTED = `CNR-7K3Q-HM9P-2XAB-CDEF.${TEST_SECRET}`;

test("a guest without a code types it into the invite form", async ({ page }) => {
  await page.goto("/fake.html?screen=guest&invite=ask");
  const field = page.getByLabel("Invite code");
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute("aria-describedby", "guest-invite-hint guest-invite-error");
  // Not a code: the error shows, the field is marked invalid and keeps focus.
  await field.fill("CNR-7K3Q");
  await page.getByRole("button", { name: "Join" }).click();
  await expect(page.locator("#guest-invite-error")).toContainText("not an invite code");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.__fake.guestInvites?.() ?? [])).toEqual([]);
  // Bare door without a secret: asks for a new invite instead of admitting.
  await field.fill("CNR-7K3Q-HM9P-2XAB-CDEF");
  await field.press("Enter");
  await expect(page.locator("#guest-invite-notice")).toContainText("new invite");
  expect(await page.evaluate(() => window.__fake.guestInvites?.() ?? [])).toEqual([]);
  // Lowercase with spaces is fine: the host's canonical dotted form is sent.
  await page.getByLabel("Invite code").fill(`7k3q hm9p 2xab cdef.${TEST_SECRET.toLowerCase()}`);
  await page.getByLabel("Invite code").press("Enter");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  expect(await page.evaluate(() => window.__fake.guestInvites?.() ?? [])).toEqual([TEST_DOTTED]);
});

test("a refused invite asks again with the reason, never the pairing message", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/fake.html?screen=guest&invite=refuse");
  await page.getByLabel("Invite code").fill(TEST_DOTTED);
  await page.getByRole("button", { name: "Join" }).click();
  const notice = page.locator("#guest-invite-notice");
  await expect(notice).toContainText("did not accept this invite code");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(page.locator("body")).not.toContainText("no longer paired");
  // Prefilled, so a retry with a fresh code is one edit away.
  await expect(page.getByLabel("Invite code")).toHaveValue(TEST_DOTTED);
  const overflow = await page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    return doc.scrollWidth - doc.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
  const join = await page.getByRole("button", { name: "Join" }).boundingBox();
  expect(join?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath("guest-invite-refused.png") });
  await page.getByLabel("Invite code").fill("CNR-1111-0000-1111-0000.MMMMMMMMMMMMMMMMMMMMMMMMMM");
  await page.getByRole("button", { name: "Join" }).click();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
});
