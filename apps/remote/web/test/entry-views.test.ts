// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_PAIR_RETURN_KEY, resumeOwnerPairReturn } from "../src/entry-path.js";
import { renderHosts, renderPair, renderSignIn } from "../src/entry-views.js";
import type { EntryViewHooks } from "../src/entry-views.js";
import { armSessionExpiredNotice } from "../src/auth.js";

function entryHooks(overrides: Partial<EntryViewHooks> = {}): EntryViewHooks {
  return {
    header: () => `<header class="topbar"><div class="topbar-inner"></div></header>`,
    online: () => [{ host_id: "h1", label: "demo host" }],
    paired: () => [],
    draft: () => ({ code: "", hostId: "h1", label: "" }),
    snapshotDraft: () => {},
    pairError: () => null,
    pairBusy: () => false,
    setPairError: () => {},
    onPair: () => {},
    onConnect: () => {},
    onPairAgain: () => {},
    ...overrides,
  };
}

describe("entry views", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
  });

  it("pairing_screen_explains_code_source", () => {
    renderPair(root, entryHooks());
    const hint = root.querySelector(".pair-hint");
    expect(hint?.textContent).toBe("Run canopy remote pair on your machine to get a code");
    expect(hint?.querySelector("code")?.textContent).toBe("canopy remote pair");
    const codeLabel = root.querySelector("#pair-code")?.closest("label");
    expect(codeLabel?.nextElementSibling).toBe(hint);
  });
});

describe("expired host sign-in", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
  });

  it("names the fix with a copy button and no Connect", () => {
    renderHosts(
      root,
      entryHooks({
        paired: () => [{ host_id: "h1", label: "demo host" }],
        online: () => [{ host_id: "h1", label: "demo host", state: "needs_login" }],
      }),
    );
    const row = root.querySelector("#host-list li");
    expect(row?.querySelector("[data-connect]")).toBeNull();
    expect(row?.textContent).toContain("This host's sign-in expired. On the host, run:");
    expect(row?.querySelector("code")?.textContent).toBe("canopy remote login");
    const copy = row?.querySelector<HTMLButtonElement>("[data-copy]");
    expect(copy?.getAttribute("data-copy")).toBe("canopy remote login");
    expect(copy?.querySelector("span")?.textContent).toBe("Copy");
  });

  it("copies the login command on tap", async () => {
    const writeText = vi.fn(async (): Promise<void> => undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      renderHosts(
        root,
        entryHooks({
          paired: () => [{ host_id: "h1", label: "demo host" }],
          online: () => [{ host_id: "h1", label: "demo host", state: "needs_login" }],
        }),
      );
      const copy = root.querySelector<HTMLButtonElement>("[data-copy]");
      copy?.click();
      expect(writeText).toHaveBeenCalledWith("canopy remote login");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(copy?.querySelector("span")?.textContent).toBe("Copied");
    } finally {
      delete (globalThis.navigator as unknown as Record<string, unknown>)["clipboard"];
    }
  });

  it("offers no pairing target when only expired hosts remain", () => {
    let error: string | null = null;
    let paired = 0;
    renderPair(
      root,
      entryHooks({
        online: () => [{ host_id: "h1", label: "demo host", state: "needs_login" }],
        draft: () => ({ code: "7K3QH-M9P2X", hostId: "", label: "" }),
        setPairError: (message) => {
          error = message;
        },
        onPair: () => {
          paired += 1;
        },
      }),
    );
    const select = root.querySelector<HTMLSelectElement>("#pair-host");
    expect(select?.disabled).toBe(true);
    expect(select?.querySelector("option")?.textContent).toBe("No hosts online");
    root
      .querySelector<HTMLFormElement>("#pair-form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(paired).toBe(0);
    expect(error).toBe("No hosts online");
  });

  it("keeps offering healthy hosts for connection", () => {
    const connected: string[] = [];
    renderHosts(
      root,
      entryHooks({
        paired: () => [
          { host_id: "h1", label: "demo host" },
          { host_id: "h2", label: "old host" },
        ],
        online: () => [
          { host_id: "h1", label: "demo host" },
          { host_id: "h2", label: "old host", state: "needs_login" },
        ],
        onConnect: (hostId) => {
          connected.push(hostId);
        },
      }),
    );
    const rows = [...root.querySelectorAll("#host-list li")];
    expect(rows).toHaveLength(2);
    const connect = rows[0]?.querySelector<HTMLButtonElement>("[data-connect]");
    expect(connect?.getAttribute("data-connect")).toBe("h1");
    connect?.click();
    expect(connected).toEqual(["h1"]);
    expect(rows[1]?.querySelector("[data-connect]")).toBeNull();
    expect(rows[1]?.textContent).toContain("This host's sign-in expired.");
  });
});

describe("reconnecting host", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
  });

  it("waits instead of connecting, naming the drop", () => {
    renderHosts(
      root,
      entryHooks({
        paired: () => [{ host_id: "h1", label: "demo host" }],
        online: () => [{ host_id: "h1", label: "demo host", state: "reconnecting" }],
      }),
    );
    const row = root.querySelector("#host-list li");
    expect(row?.querySelector("[data-connect]")).toBeNull();
    expect(row?.textContent).toContain("reconnecting");
  });

  it("offers no pairing target when only reconnecting hosts remain", () => {
    renderPair(
      root,
      entryHooks({
        online: () => [{ host_id: "h1", label: "demo host", state: "reconnecting" }],
        draft: () => ({ code: "", hostId: "", label: "" }),
      }),
    );
    const select = root.querySelector<HTMLSelectElement>("#pair-host");
    expect(select?.disabled).toBe(true);
    expect(select?.querySelector("option")?.textContent).toBe("No hosts online");
  });
});

describe("session-expiry sign-in notice", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    sessionStorage.clear();
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
    sessionStorage.clear();
  });

  it("shows no notice on a normal first visit", () => {
    renderSignIn(root, entryHooks());
    expect(root.querySelector(".session-expired")).toBeNull();
    expect(root.querySelector("#signin-go")).not.toBeNull();
  });

  it("shows the notice above the button once when arriving from expiry", () => {
    armSessionExpiredNotice();
    renderSignIn(root, entryHooks());
    const notice = root.querySelector(".session-expired");
    const button = root.querySelector("#signin-go");
    expect(notice?.textContent).toBe("Your session expired. Sign in again to continue.");
    if (notice === null || button === null || notice.parentElement === null) {
      throw new Error("missing sign-in notice or button");
    }
    const order = [...notice.parentElement.children];
    expect(order.indexOf(notice)).toBeLessThan(order.indexOf(button));
    // One-time: the next paint reads clean.
    renderSignIn(root, entryHooks());
    expect(root.querySelector(".session-expired")).toBeNull();
  });
});

describe("sign-in keeps the pairing code", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    sessionStorage.clear();
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
    sessionStorage.clear();
  });

  it("stashes the live draft code for the trip back", () => {
    renderSignIn(
      root,
      entryHooks({ draft: () => ({ code: "7K3QH-M9P2X", hostId: "", label: "" }) }),
    );
    expect(sessionStorage.getItem(OWNER_PAIR_RETURN_KEY)).not.toBeNull();
    expect(resumeOwnerPairReturn(Date.now())).toBe("7K3QH-M9P2X");
  });

  it("stashes nothing for a blank draft", () => {
    renderSignIn(root, entryHooks());
    expect(sessionStorage.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();
  });
});
