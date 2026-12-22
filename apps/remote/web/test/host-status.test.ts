// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import {
  hostPresence,
  REMOTE_APP_VERSION,
  renderHostStatus,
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
});

describe("renderHostStatus", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
  });

  const paint = (overrides: Partial<Parameters<typeof renderHostStatus>[0]> = {}): void => {
    root.innerHTML =
      `<div id="session-list"></div>` +
      renderHostStatus({
        login: "octo",
        hostId: "h1",
        hostLabel: "demo host",
        online: [{ host_id: "h1", label: "demo host" }],
        ...overrides,
      });
    wireHostStatus(root);
  };

  it("renders the online host with the sign-in hint and the app version", () => {
    paint();
    const section = root.querySelector("#host-status");
    expect(section?.getAttribute("aria-label")).toBe("Host status");
    expect(section?.querySelector(".host-status-name")?.textContent).toBe("demo host");
    expect(section?.querySelector(".host-status-sub")?.textContent).toBe("online");
    expect(section?.querySelector(".dot-run")).not.toBeNull();
    expect(section?.textContent).toContain("sign-in lasts 30 days");
    expect(section?.textContent).toContain(`Remote app v${REMOTE_APP_VERSION}`);
    expect(section?.querySelector("[data-connect]")).toBeNull();
    expect(section?.querySelector("[data-copy]")).toBeNull();
  });

  it("renders an offline host with the dead dot", () => {
    paint({ online: [] });
    expect(root.querySelector(".host-status-sub")?.textContent).toBe("offline");
    expect(root.querySelector(".dot-dead")).not.toBeNull();
  });

  it("renders a needs_login host with the fix, a copy button and no connect", () => {
    paint({ online: [{ host_id: "h1", label: "demo host", state: "needs_login" }] });
    const section = root.querySelector("#host-status");
    expect(section?.querySelector(".host-status-sub")?.textContent).toBe("sign-in expired");
    const expired = section?.querySelector(".host-expired");
    expect(expired?.textContent).toContain("This host's sign-in expired. On the host, run:");
    expect(expired?.querySelector("code")?.textContent).toBe("canopy remote login");
    const copy = expired?.querySelector<HTMLButtonElement>("[data-copy]");
    expect(copy?.getAttribute("data-copy")).toBe("canopy remote login");
    expect(copy?.querySelector("span")?.textContent).toBe("Copy");
    expect(section?.querySelector("[data-connect]")).toBeNull();
  });

  it("renders signed-out without a login", () => {
    paint({ login: null });
    expect(root.querySelector(".host-status-line")?.textContent).toBe("Signed out");
  });

  it("falls back to the host id without a label", () => {
    paint({ hostLabel: "" });
    expect(root.querySelector(".host-status-name")?.textContent).toBe("h1");
  });

  it("tapping the host row scrolls to the session list and never connects", () => {
    paint();
    const list = root.querySelector("#session-list") as unknown as {
      scrollIntoView?: () => void;
    };
    const scroll = vi.fn();
    list.scrollIntoView = scroll;
    root.querySelector<HTMLButtonElement>("#host-status-open")?.click();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("copies the login command on tap", async () => {
    paint({ online: [{ host_id: "h1", label: "demo host", state: "needs_login" }] });
    const copy = vi.fn(async () => true);
    wireHostStatus(root, copy);
    root.querySelector<HTMLButtonElement>("#host-status [data-copy]")?.click();
    expect(copy).toHaveBeenCalledWith("canopy remote login");
    await Promise.resolve();
    expect(
      root.querySelector("#host-status [data-copy] span")?.textContent,
    ).toBe("Copied");
  });

  it("names a copy failure in place", async () => {
    paint({ online: [{ host_id: "h1", label: "demo host", state: "needs_login" }] });
    wireHostStatus(root, async () => false);
    root.querySelector<HTMLButtonElement>("#host-status [data-copy]")?.click();
    await Promise.resolve();
    expect(root.querySelector("#host-status [data-copy] span")?.textContent).toBe(
      TERM_COPY_FAILURE,
    );
  });
});

describe("the sessions home status card", () => {
  let root: HTMLDivElement;
  let shell: Shell;
  let connected: string[];

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    connected = [];
    const calls = noopCalls();
    calls.onConnect = (hostId) => {
      connected.push(hostId);
    };
    shell = createShell(root, new SessionStore(), calls, { catalog: new CatalogStore() });
    shell.setLogin("octo");
    shell.setHostLabel("demo host");
    shell.setHostId("h1");
    shell.setConnectionState("connected");
    shell.showSessions();
  });

  afterEach(() => {
    root.remove();
    document.body.innerHTML = "";
  });

  it("sits above the session list and follows the hosts frames", () => {
    const card = root.querySelector("#host-status");
    const list = root.querySelector("#session-list");
    expect(card).not.toBeNull();
    expect(list).not.toBeNull();
    expect(card?.compareDocumentPosition(list as Element)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // No hosts frame yet: the connected host reads offline.
    expect(card?.querySelector(".host-status-sub")?.textContent).toBe("offline");
    // The relay's hosts frame lands: the card patches in place, no connect.
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host" }]);
    expect(root.querySelector("#host-status .host-status-sub")?.textContent).toBe("online");
    expect(root.querySelector("#session-list")).toBe(list);
    expect(connected).toEqual([]);
  });

  it("shows the expired sign-in without offering a connection", () => {
    shell.setOnlineHosts([{ host_id: "h1", label: "demo host", state: "needs_login" }]);
    const card = root.querySelector("#host-status");
    expect(card?.textContent).toContain("This host's sign-in expired. On the host, run:");
    expect(card?.querySelector("[data-connect]")).toBeNull();
    card?.querySelector<HTMLButtonElement>("#host-status-open")?.click();
    expect(connected).toEqual([]);
  });
});
