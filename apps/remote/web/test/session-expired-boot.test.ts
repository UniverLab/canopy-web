// SPDX-License-Identifier: Apache-2.0
// Booting with a dead session: a stale hint plus a 401 on /auth/me lands
// on the sign-in screen with the one-time expiry notice, while a normal
// first visit fetches nothing and shows no notice.
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_EXPIRED_NOTICE_KEY, SESSION_HINT_KEY } from "../src/auth.js";

const NOTICE = "Your session expired. Sign in again to continue.";
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function pollFor(label: string, ready: () => boolean, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("the entry point boot with a dead session", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("fetches nothing and shows no notice on a normal first visit", async () => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    sessionStorage.clear();
    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        fetched.push(url);
        return new Response("not found", { status: 404 });
      }),
    );

    await import("../src/main.js");
    await pollFor("the sign-in screen", () => document.querySelector("main.signin") !== null);

    expect(fetched).toEqual([]);
    expect(document.querySelector(".session-expired")).toBeNull();
    expect(document.querySelector("#signin-go")).not.toBeNull();
    await flush();
  });

  it("shows the expiry notice when the hint outlives the session", async () => {
    vi.resetModules();
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(SESSION_HINT_KEY, "1");
    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        fetched.push(url);
        if (url.endsWith("/auth/me")) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }),
    );

    await import("../src/main.js");
    await pollFor("the sign-in screen", () => document.querySelector("main.signin") !== null);

    expect(fetched.filter((url) => url.endsWith("/auth/me"))).toHaveLength(1);
    expect(document.querySelector(".session-expired")?.textContent).toBe(NOTICE);
    expect(sessionStorage.getItem(SESSION_EXPIRED_NOTICE_KEY)).toBeNull();
    await flush();
  });
});
