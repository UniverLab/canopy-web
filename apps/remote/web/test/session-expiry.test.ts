// SPDX-License-Identifier: Apache-2.0
// The expired-session sign-out through the real entry point: a 4401
// `session_expired` close lands on the sign-in screen with the one-time
// notice and a cleared hint, while a normal socket drop keeps the pair
// screen, keeps the hint, and reconnects instead of signing out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_EXPIRED_NOTICE_KEY, SESSION_HINT_KEY } from "../src/auth.js";
import { SESSION_EXPIRED_CLOSE_CODE } from "../src/relay.js";

const NOTICE = "Your session expired. Sign in again to continue.";

/** Just enough WebSocket for the relay socket: open, close with a code. */
class StubSocket {
  static readonly OPEN = 1;

  static instances: StubSocket[] = [];

  readonly url: string;

  readyState = 0;

  onopen: ((ev: Event) => void) | null = null;

  onmessage: ((ev: MessageEvent) => void) | null = null;

  onclose: ((ev: CloseEvent) => void) | null = null;

  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    StubSocket.instances.push(this);
  }

  open(): void {
    this.readyState = StubSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  close(code = 1005, reason = ""): void {
    this.readyState = 3;
    this.onclose?.(new CloseEvent("close", { code, reason }));
  }
}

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

describe("the entry point on relay closes", () => {
  const fetched: string[] = [];

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(
    "keeps the pair screen on a normal drop and signs out with the notice on 4401",
    async () => {
      expect(SESSION_EXPIRED_CLOSE_CODE).toBe(4401);
      document.body.innerHTML = '<div id="app"></div>';
      localStorage.setItem(SESSION_HINT_KEY, "1");
      sessionStorage.clear();
      StubSocket.instances = [];
      fetched.length = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          fetched.push(url);
          if (url.endsWith("/auth/me")) {
            return new Response(JSON.stringify({ login: "octo", uid: 7 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response("not found", { status: 404 });
        }),
      );
      vi.stubGlobal("WebSocket", StubSocket);

      await import("../src/main.js");
      await pollFor("the relay socket", () => StubSocket.instances.length >= 1);
      StubSocket.instances[0]?.open();
      await pollFor("the pair screen", () => document.querySelector("main.pair") !== null);
      expect(StubSocket.instances[0]?.url).toContain("/ws/device");

      // A normal drop is not an expiry: the page stays, the hint stays,
      // and no sign-in notice is armed.
      StubSocket.instances[0]?.close(1006, "");
      await flush();
      await flush();
      expect(document.querySelector("main.signin")).toBeNull();
      expect(document.querySelector("main.pair")).not.toBeNull();
      expect(localStorage.getItem(SESSION_HINT_KEY)).toBe("1");
      expect(sessionStorage.getItem(SESSION_EXPIRED_NOTICE_KEY)).toBeNull();
      expect(fetched.filter((url) => url.endsWith("/auth/me"))).toHaveLength(2);

      // The drop keeps retrying: the keepalive opens a fresh socket.
      await pollFor("the reconnect", () => StubSocket.instances.length >= 2, 12000);

      // The expired session signs out: sign-in with the notice above the
      // button, the hint forgotten, and no logout round trip (the cookie
      // is already dead).
      StubSocket.instances[StubSocket.instances.length - 1]?.close(
        SESSION_EXPIRED_CLOSE_CODE,
        "session_expired",
      );
      await flush();
      await flush();
      const signin = document.querySelector("main.signin");
      expect(signin).not.toBeNull();
      expect(document.querySelector("main.pair")).toBeNull();
      const notice = document.querySelector(".session-expired");
      const button = document.querySelector("#signin-go");
      if (notice === null || button === null || notice.parentElement === null) {
        throw new Error("missing sign-in notice or button");
      }
      expect(notice.textContent).toBe(NOTICE);
      expect(notice.parentElement.isSameNode(signin)).toBe(true);
      const order = [...notice.parentElement.children];
      expect(order.indexOf(notice)).toBeLessThan(order.indexOf(button));
      expect(localStorage.getItem(SESSION_HINT_KEY)).toBeNull();
      expect(sessionStorage.getItem(SESSION_EXPIRED_NOTICE_KEY)).toBeNull();
      expect(fetched.some((url) => url.includes("/auth/logout"))).toBe(false);
    },
    30000,
  );
});
