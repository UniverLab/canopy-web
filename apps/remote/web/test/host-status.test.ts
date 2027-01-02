// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import {
  hostPresence,
  presenceText,
  renderExpiredNotice,
  renderExpiredSlot,
  wireHostStatus,
} from "../src/host-status.js";
import { SessionStore } from "../src/sessions.js";
import { TERM_COPY_FAILURE } from "../src/term-copy.js";

function noopCalls(): ShellCallbacks {
  return {
    onPair: () => {},
    onConnect: () => {},
    onDisconnect: () => {},
    onRetry: () => {},
    onPairAgain: () => {},
    onOpenSession: () => {},
    onLeaveSession: () => {},
    onSignOut: () => {},
    onForgetDevice: () => {},
    onKeyPress: () => {},
    onTerminalInput: () => {},
    onControlSize: () => {},
    onReleaseSize: () => {},
    onKill: () => true,
    onSpawn: () => true,
    onCompose: () => true,
    onSendDraft: () => true,
    onSendTyped: () => true,
    onSchedule: () => true,
    onScheduledList: () => true,
    onScheduledCancel: () => true,
    onGraphsRequest: () => {},
    onWatchGraph: () => {},
    onUnwatchGraph: () => {},
    onGraphControl: () => true,
  };
}

describe("hostPresence", () => {
  it("is online for a listed host without a state", () => {
    expect(hostPresence("h1", [{ host_id: "h1", label: "demo host" }])).toBe("online");
  });

  it("is offline for a host missing from the frame", () => {
    expect(hostPresence("h1", [{ host_id: "h2", label: "other host" }])).toBe("offline");
    expect(hostPresence("h1", [])).toBe("offline");
  });

  it("is needs_login for a flagged host", () => {
    expect(
      hostPresence("h1", [{ host_id: "h1", label: "demo host", state: "needs_login" }]),
    ).toBe("needs_login");
  });

  it("is reconnecting for a host whose socket dropped", () => {
    expect(
      hostPresence("h1", [{ host_id: "h1", label: "demo host", state: "reconnecting" }]),
    ).toBe("reconnecting");
  });

  it("words each presence for the settings view", () => {
    expect(presenceText("online")).toBe("online");
    expect(presenceText("offline")).toBe("offline");
    expect(presenceText("needs_login")).toBe("sign-in expired");
    expect(presenceText("reconnecting")).toBe("reconnecting");
  });
});

describe("renderExpiredNotice", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
  });

  const state = (online: Parameters<typeof renderExpiredNotice>[0]["online"]) => ({
    login: "octo",
    hostId: "h1",
    hostLabel: "demo host",
    online,
  });

  it("is empty while the host is online or offline: nothing to act on", () => {
    expect(renderExpiredNotice(state([{ host_id: "h1", label: "demo host" }]))).toBe("");
    expect(renderExpiredNotice(state([]))).toBe("");
  });

  it("stays empty while the host is reconnecting: no sign-in to fix", () => {
    expect(
      renderExpiredNotice(state([{ host_id: "h1", label: "demo host", state: "reconnecting" }])),
    ).toBe("");
  });

  it("names the fix and carries the copy button for an expired sign-in", () => {
    root.innerHTML = renderExpiredNotice(
      state([{ host_id: "h1", label: "demo host", state: "needs_login" }]),
    );
    const expired = root.querySelector(".host-expired");
    expect(expired?.textContent).toContain("This host's sign-in expired. On the host, run:");
    expect(expired?.querySelector("code")?.textContent).toBe("canopy remote login");
    const copy = expired?.querySelector<HTMLButtonElement>("[data-copy]");
    expect(copy?.getAttribute("data-copy")).toBe("canopy remote login");
    expect(copy?.querySelector("span")?.textContent).toBe("Copy");
    expect(root.querySelector("[data-connect]")).toBeNull();
  });

  it("copies the login command on tap", async () => {
    root.innerHTML = renderExpiredSlot(
      state([{ host_id: "h1", label: "demo host", state: "needs_login" }]),
    );
    const copy = vi.fn(async () => true);
    wireHostStatus(root, copy);
    root.querySelector<HTMLButtonElement>("[data-copy]")?.click();
    expect(copy).toHaveBeenCalledWith("canopy remote login");
    await Promise.resolve();
    expect(root.querySelector("[data-copy] span")?.textContent).toBe("Copied");
  });

  it("names a copy failure in place", async () => {
    root.innerHTML = renderExpiredSlot(
      state([{ host_id: "h1", label: "demo host", state: "needs_login" }]),
    );
    wireHostStatus(root, async () => false);
    root.querySelector<HTMLButtonElement>("[data-copy]")?.click();
    await Promise.resolve();
    expect(root.querySelector("[data-copy] span")?.textContent).toBe(TERM_COPY_FAILURE);
  });
});

describe("the sessions home expired notice", () => {
  let root: HTMLDivElement;
  let shell: Shell;
  let connected: string[];

  beforeEach(() => {
    // Phone layout: the sessions home keeps #session-list here. happy-dom
    // matches the desktop query by default, while the computer Overview
    // shows sessions in the side column instead.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    root = document.createElement("div");
    document.body.appendChild(root);
    connected = [];
    const calls = noopCalls();
    calls.onConnect = (hostId) => {
      connected.push(hostId);
    };
    // The first (empty) list has arrived, so the tabs and #session-list stand.
    const sessions = new SessionStore();
    sessions.replace([]);
    shell = createShell(root, sessions, calls, { catalog: new CatalogStore() });
    shell.setLogin("octo");
    shell.setHostLabel("demo host");
    shell.setHostId("h1");
    shell.setConnectionState("connected");
    shell.showSessions();
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("is absent while the host is fine, and the card is gone from home", () => {
    expect(root.querySelector("#host-status")).toBeNull();
    expect(root.querySelector("#host-expired-slot")).not.toBeNull();
    expect(root.querySelector("#host-expired-slot")?.textContent).toBe("");
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host" }]);
    expect(root.querySelector("#host-expired")).toBeNull();
  });

  it("shows the expired sign-in above the session list without offering a connection", () => {
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host", state: "needs_login" }]);
    const notice = root.querySelector("#host-expired");
    expect(notice?.textContent).toContain("This host's sign-in expired. On the host, run:");
    expect(root.querySelector("[data-connect]")).toBeNull();
    expect(notice?.compareDocumentPosition(root.querySelector("#session-list") as Element)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(connected).toEqual([]);
  });

  it("clears the notice when the host signs in again", () => {
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host", state: "needs_login" }]);
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host" }]);
    expect(root.querySelector("#host-expired")).toBeNull();
  });
});
