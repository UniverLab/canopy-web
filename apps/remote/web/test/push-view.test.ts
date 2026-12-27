// SPDX-License-Identifier: Apache-2.0
// The Notifications section's general switch: one role="switch" named
// Notifications, outside the per-kind block, which appears only when on.
import { describe, expect, it, vi } from "vitest";
import { PushSection } from "../src/push-section.js";
import type { PushController } from "../src/push.js";
import type { KindsModel } from "../src/push-kinds.js";
import { renderPushKinds } from "../src/push-kinds-view.js";
import { renderPushRow } from "../src/push-view.js";
import type { PushRowModel } from "../src/push-view.js";
import type { PushStatus } from "../src/push.js";

const ALL_ON = {
  graph_approval: true,
  graph_blocked: true,
  graph_failed: true,
  graph_completed: true,
  file_received: true,
  agent_message: true,
};

const READY: KindsModel = { status: "ready", kinds: ALL_ON, saving: false, note: null };

function row(status: PushStatus, patch: Partial<PushRowModel> = {}): PushRowModel {
  return {
    supported: true,
    status,
    note: null,
    iosNeedsInstall: false,
    hostLabel: "demo host",
    ...patch,
  };
}

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

function toggle(root: HTMLElement): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>("#push-toggle");
  if (button === null) {
    throw new Error("no general switch");
  }
  return button;
}

describe("renderPushRow general switch", () => {
  it("off shows only the general switch, its state line and no divider or kinds", () => {
    const root = mount(renderPushRow(row("off")));
    const sw = toggle(root);
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.getAttribute("aria-label")).toBe("Notifications");
    expect(sw.hasAttribute("data-kind")).toBe(false);
    expect(sw.classList.contains("pk-switch")).toBe(true);
    expect(root.querySelector(".pk")).toBeNull();
    expect(root.querySelector(".pk-sep")).toBeNull();
    expect(root.querySelector("hr")).toBeNull();
    expect(root.querySelector(".push-state")?.textContent).toBe("Off for this host · demo host");
  });

  it("on with the per-kind choices draws the kinds under the switch", () => {
    const html = renderPushRow(row("on")) + renderPushKinds(READY);
    const root = mount(html);
    expect(toggle(root).getAttribute("aria-checked")).toBe("true");
    expect(toggle(root).querySelector("em")?.textContent).toBe("On");
    const kinds = root.querySelector(".pk");
    expect(kinds).not.toBeNull();
    expect(kinds?.querySelectorAll('[role="switch"][data-kind]')).toHaveLength(6);
    expect(toggle(root).closest(".pk")).toBeNull();
  });

  it("on without push_kinds draws the switch as on and no kinds block", () => {
    const root = mount(renderPushRow(row("on")));
    expect(toggle(root).getAttribute("aria-checked")).toBe("true");
    expect(root.querySelector(".pk")).toBeNull();
  });

  it("busy shows Working… and disables the switch", () => {
    const root = mount(renderPushRow(row("busy")));
    const sw = toggle(root);
    expect(sw.querySelector("em")?.textContent).toBe("Working…");
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute("aria-disabled")).toBe("true");
  });

  it("a refusal returns the switch to off and shows its note in a status region", () => {
    const root = mount(
      renderPushRow(row("off", { note: "Notifications are blocked in this browser." })),
    );
    expect(toggle(root).getAttribute("aria-checked")).toBe("false");
    const note = root.querySelector('p[role="status"]');
    expect(note?.textContent).toBe("Notifications are blocked in this browser.");
  });

  it("a blocked browser shows Blocked and an off switch", () => {
    const root = mount(renderPushRow(row("blocked")));
    expect(toggle(root).getAttribute("aria-checked")).toBe("false");
    expect(root.querySelector(".push-state")?.textContent).toBe("Blocked · demo host");
  });
});

describe("PushSection busy guard", () => {
  it("a click while busy sends nothing: no turn on and no turn off", () => {
    const root = mount(renderPushRow(row("busy")));
    const turnOn = vi.fn();
    const turnOff = vi.fn();
    const stub = {
      state: () => ({ supported: true, status: "busy", note: null }),
      turnOn,
      turnOff,
      kindsFor: () => null,
      kinds: { show: vi.fn(), hide: vi.fn(), set: vi.fn(), retry: vi.fn() },
    };
    const section = new PushSection(root, stub as unknown as PushController, {
      hostId: () => "host-a",
      hostLabel: () => "demo host",
    });
    section.wire();
    toggle(root).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(turnOn).not.toHaveBeenCalled();
    expect(turnOff).not.toHaveBeenCalled();
  });
});
