// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderHostOptions, renderInstallMenuButton, renderTopbar, wireAccount } from "../src/chrome.js";
import type { TopbarState } from "../src/chrome.js";

function state(overrides: Partial<TopbarState> = {}): TopbarState {
  return {
    login: "octo",
    hostLabel: "demo host",
    presence: "online",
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

  it("puts the host label in its own box so a long name can be cut inside the chip", () => {
    const root = document.createElement("div");
    root.innerHTML = renderTopbar(state({ hostLabel: "a-very-long-host-name-that-must-be-cut-with-an-ellipsis" }));
    const chip = root.querySelector(".host.chip") as HTMLElement;
    const label = chip.querySelector(".host-name") as HTMLElement;
    expect(label.textContent).toBe("a-very-long-host-name-that-must-be-cut-with-an-ellipsis");
    expect(label.parentElement).toBe(chip);
  });

  it("puts the account name in its own box so a long login can be cut inside the chip", () => {
    const root = document.createElement("div");
    root.innerHTML = renderTopbar(state({ login: "a-very-long-account-name-that-must-be-cut-with-an-ellipsis" }));
    const chip = root.querySelector("summary.login.chip") as HTMLElement;
    const label = chip.querySelector(".login-name") as HTMLElement;
    expect(label.textContent).toBe("a-very-long-account-name-that-must-be-cut-with-an-ellipsis");
    expect(label.parentElement).toBe(chip);
  });

  it("renders Canopy's 10-line SVG banner and lowercase Old Standard TT remote tag", () => {
    const html = renderTopbar(state());
    expect(html).not.toContain("<style");
    expect(html).not.toContain("style=");

    const root = document.createElement("div");
    root.innerHTML = html;
    expect(root.querySelectorAll("style")).toHaveLength(0);

    const home = root.querySelector("#brand-home") as HTMLElement;
    expect(home.getAttribute("aria-label")).toBe("Canopy remote, home");

    const col = home.querySelector(".brand-banner-col") as HTMLElement;
    expect(col).not.toBeNull();

    const svg = col.querySelector("svg.look-banner-header.look-banner-header-canopy") as SVGElement;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("role")).toBeNull();
    expect(svg.getAttribute("viewBox")).toBe("0 0 60 20");

    const lines = svg.querySelectorAll("g.look-banner-line");
    expect(lines).toHaveLength(10);
    for (const line of lines) {
      expect(line.getAttribute("fill")).toMatch(/^#[0-9a-f]{6}$/i);
    }

    const vh = col.querySelector(".look-banner-vh") as HTMLElement;
    expect(vh.textContent).toBe("Canopy Remote");

    // "remote" is drawn in pixels inside the same SVG: no separate text tag.
    expect(col.querySelector(".brand-remote-tag")).toBeNull();
    expect(col.querySelectorAll(".look-banner-remote rect")).toHaveLength(44);

    const bannerCss = readFileSync(
      join(process.cwd(), "packages/look/banner/banner.css"),
      "utf8",
    );
    expect(bannerCss).not.toContain(".brand-remote-tag");
  });
});

describe("renderInstallMenuButton", () => {
  it("is a menu button naming the install", () => {
    const root = document.createElement("div");
    root.innerHTML = renderInstallMenuButton();
    const button = root.querySelector("#install-menu") as HTMLElement;
    expect(button?.tagName.toLowerCase()).toBe("button");
    expect(button.querySelector("span")?.textContent).toBe("Install app");
    expect(button.querySelector("svg")).not.toBeNull();
  });
});

describe("account menu install entry", () => {
  function menuRoot(showInstall?: boolean): HTMLElement {
    const root = document.createElement("div");
    root.innerHTML = renderTopbar(state({ showInstall }));
    const menu = root.querySelector(".account-menu") as HTMLElement;
    expect(menu).not.toBeNull();
    return root;
  }

  it("sits after Disconnect and before sign-out when shown", () => {
    const menu = menuRoot(true).querySelector(".account-menu") as HTMLElement;
    const ids = [...menu.querySelectorAll("button")].map((button) => button.id);
    expect(ids[0]).toBe("menu-disconnect");
    expect(ids[1]).toBe("install-menu");
    expect(ids).toContain("signout-menu");
  });

  it("stays out unless the shell asks for it", () => {
    expect(menuRoot().querySelector("#install-menu")).toBeNull();
    expect(menuRoot(false).querySelector("#install-menu")).toBeNull();
  });

  it("wires the install tap to the shell's handler", () => {
    const root = menuRoot(true);
    let taps = 0;
    wireAccount(root, {
      onSignOut: () => {},
      onDisconnect: () => {},
      onForget: () => {},
      onToggle: () => {},
      onInstall: () => {
        taps += 1;
      },
    });
    root.querySelector<HTMLButtonElement>("#install-menu")?.click();
    expect(taps).toBe(1);
  });

  it("wires nothing installable when the entry is absent", () => {
    const root = menuRoot(false);
    let signedOut = 0;
    wireAccount(root, {
      onSignOut: () => {
        signedOut += 1;
      },
      onDisconnect: () => {},
      onForget: () => {},
      onToggle: () => {},
    });
    expect(root.querySelector("#install-menu")).toBeNull();
    root.querySelector<HTMLButtonElement>("#signout-menu")?.click();
    expect(signedOut).toBe(1);
  });
});

describe("account menu frame entries", () => {
  function menuRoot(): HTMLElement {
    const root = document.createElement("div");
    root.innerHTML = renderTopbar(state({ showInstall: true }));
    return root;
  }

  it("leads with the host name and its connection state", () => {
    const menu = menuRoot().querySelector(".account-menu") as HTMLElement;
    const host = menu.querySelector(".account-host") as HTMLElement;
    expect(host.textContent).toContain("demo host");
    expect(host.textContent).toContain("online");
  });

  it("orders Disconnect, Install and Sign out after the host line", () => {
    const menu = menuRoot().querySelector(".account-menu") as HTMLElement;
    const ids = [...menu.querySelectorAll("button")].map((button) => button.id);
    expect(ids).toEqual(["menu-disconnect", "install-menu", "signout-menu", "forget-menu"]);
  });

  it("wires the menu Disconnect to the shell's handler", () => {
    const root = menuRoot();
    let taps = 0;
    wireAccount(root, {
      onSignOut: () => {},
      onDisconnect: () => {
        taps += 1;
      },
      onForget: () => {},
      onToggle: () => {},
    });
    root.querySelector<HTMLButtonElement>("#menu-disconnect")?.click();
    expect(taps).toBe(1);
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

  it("reads No hosts online when only reconnecting hosts remain", () => {
    expect(
      renderHostOptions([{ host_id: "h1", label: "demo host", state: "reconnecting" }], ""),
    ).toBe(`<option value="" selected>No hosts online</option>`);
  });
});
