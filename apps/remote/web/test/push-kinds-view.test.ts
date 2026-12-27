// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import type { KindsModel } from "../src/push-kinds.js";
import {
  PUSH_KIND_LABELS,
  PUSH_KINDS_ABOUT,
  renderPushKinds,
  wirePushKinds,
} from "../src/push-kinds-view.js";
import { PREF_KINDS } from "../src/push-protocol.js";
import type { PushPrefs } from "../src/push-protocol.js";

const ALL_ON: PushPrefs = {
  graph_approval: true,
  graph_blocked: true,
  graph_failed: true,
  graph_completed: true,
  file_received: true,
  agent_message: true,
};

function model(patch: Partial<KindsModel> = {}): KindsModel {
  return { status: "ready", kinds: ALL_ON, saving: false, note: null, ...patch };
}

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

describe("renderPushKinds", () => {
  it("paints no switch for a kind the host's list lacks", () => {
    const hostWithout: PushPrefs = { ...ALL_ON };
    delete hostWithout.agent_message;
    const root = mount(renderPushKinds(model({ kinds: hostWithout })));
    expect([...root.querySelectorAll('[role="switch"]')].map((button) => button.getAttribute("data-kind"))).not.toContain(
      "agent_message",
    );
  });

  it("paints six role=switch controls in the spec's order, named by their label", () => {
    const root = mount(renderPushKinds(model({ kinds: { ...ALL_ON, graph_failed: false } })));
    const switches = [...root.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
    expect(switches.map((button) => button.dataset.kind)).toEqual([
      "graph_approval",
      "graph_blocked",
      "graph_failed",
      "graph_completed",
      "file_received",
      "agent_message",
    ]);
    expect(PREF_KINDS.map((kind) => PUSH_KIND_LABELS[kind])).toEqual([
      "Needs your approval",
      "Graph blocked",
      "Graph failed",
      "Graph finished",
      "File from an agent",
      "Messages from agents",
    ]);
    for (const button of switches) {
      const name = PUSH_KIND_LABELS[button.dataset.kind as keyof typeof PUSH_KIND_LABELS];
      expect(button.getAttribute("aria-label")).toBe(name);
      expect(button.textContent).toContain(name);
    }
  });

  it("shows each state as text and as the thumb's position, not colour alone", () => {
    const root = mount(renderPushKinds(model({ kinds: { ...ALL_ON, graph_failed: false } })));
    const failed = root.querySelector<HTMLButtonElement>('[data-kind="graph_failed"]');
    const blocked = root.querySelector<HTMLButtonElement>('[data-kind="graph_blocked"]');
    expect(failed?.getAttribute("aria-checked")).toBe("false");
    expect(failed?.querySelector("em")?.textContent).toBe("Off");
    expect(blocked?.getAttribute("aria-checked")).toBe("true");
    expect(blocked?.querySelector("em")?.textContent).toBe("On");
  });

  it("keeps the switches disabled and shows no state while the choices load", () => {
    const root = mount(renderPushKinds(model({ status: "loading", kinds: null })));
    for (const button of root.querySelectorAll<HTMLButtonElement>('[role="switch"]')) {
      expect(button.disabled).toBe(true);
      expect(button.querySelector("em")?.textContent).toBe("Loading…");
      expect(button.hasAttribute("aria-checked")).toBe(false);
    }
  });

  it("disables every switch while one save is in flight", () => {
    const root = mount(renderPushKinds(model({ saving: true })));
    const switches = root.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    expect(switches).toHaveLength(6);
    for (const button of switches) {
      expect(button.disabled).toBe(true);
    }
  });

  it("offers a retry when the choices could not be loaded", () => {
    const root = mount(renderPushKinds(model({ status: "failed", kinds: null })));
    expect(root.textContent).toContain("Could not load your choices.");
    expect(root.querySelector("#push-kinds-retry")?.textContent).toBe("Try again");
    expect(root.querySelector('[role="switch"]')).toBeNull();
  });

  it("says a failed save under the switches, in a status region", () => {
    const root = mount(renderPushKinds(model({ note: "Could not save. Try again." })));
    const note = root.querySelector('p[role="status"]');
    expect(note?.textContent).toBe("Could not save. Try again.");
  });

  it("carries the line about the notification list", () => {
    const root = mount(renderPushKinds(model()));
    expect(root.textContent).toContain(PUSH_KINDS_ABOUT);
    expect(PUSH_KINDS_ABOUT).toBe("Kinds you turn off still appear in the notification list.");
  });
});

describe("wirePushKinds", () => {
  it("sends the opposite of a switch's state for its kind", () => {
    const root = mount(renderPushKinds(model({ kinds: { ...ALL_ON, graph_blocked: false } })));
    const onSet = vi.fn();
    const onRetry = vi.fn();
    wirePushKinds(root, { onSet, onRetry });
    root.querySelector<HTMLButtonElement>('[data-kind="graph_blocked"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-kind="file_received"]')?.click();
    expect(onSet).toHaveBeenNthCalledWith(1, "graph_blocked", true);
    expect(onSet).toHaveBeenNthCalledWith(2, "file_received", false);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("calls the retry from the failed state", () => {
    const root = mount(renderPushKinds(model({ status: "failed", kinds: null })));
    const onRetry = vi.fn();
    wirePushKinds(root, { onSet: vi.fn(), onRetry });
    root.querySelector<HTMLButtonElement>("#push-kinds-retry")?.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
