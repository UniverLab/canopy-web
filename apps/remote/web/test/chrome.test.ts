// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { renderHostOptions, renderTopbar } from "../src/chrome.js";
import type { TopbarState } from "../src/chrome.js";

function state(overrides: Partial<TopbarState> = {}): TopbarState {
  return {
    login: "octo",
    hostLabel: "demo host",
    connectionState: "connected",
    link: "wifi",
    signOutError: null,
    accountOpen: false,
    ...overrides,
  };
}

describe("renderTopbar", () => {
  it("carries the honeycomb host as the band's first child", () => {
    const root = document.createElement("div");
    root.innerHTML = renderTopbar(state());
    const bar = root.querySelector(".topbar") as HTMLElement;
    const host = bar.firstElementChild as HTMLElement;
    expect(host.id).toBe("fondo");
    expect(host.className).toBe("fondo");
    expect(host.getAttribute("aria-hidden")).toBe("true");
    expect(bar.querySelector(".topbar-inner")).not.toBeNull();
  });

  it("carries the host on the signed-out band too", () => {
    const root = document.createElement("div");
    root.innerHTML = renderTopbar(state({ login: null, hostLabel: "" }));
    expect(root.querySelector(".topbar > #fondo")).not.toBeNull();
  });
});

describe("renderHostOptions", () => {
  it("skips a host whose sign-in expired but keeps healthy hosts", () => {
    const html = renderHostOptions(
      [
        { host_id: "h1", label: "demo host", state: "needs_login" },
        { host_id: "h2", label: "old host" },
      ],
      "",
    );
    expect(html).not.toContain("h1");
    expect(html).not.toContain("demo host");
    expect(html).toContain("h2");
  });

  it("reads No hosts online when only expired hosts remain", () => {
    expect(
      renderHostOptions([{ host_id: "h1", label: "demo host", state: "needs_login" }], ""),
    ).toBe(`<option value="" selected>No hosts online</option>`);
  });
});
