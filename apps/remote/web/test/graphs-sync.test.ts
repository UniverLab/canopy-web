// SPDX-License-Identifier: Apache-2.0
// The Graphs list keeps itself current: the 10 s rhythm, one request in
// flight, the 15 s deadline, the gates (screen, page, link), the pulse and
// the failure colour, and a repaint that keeps the list still.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderGraphsList } from "../src/graphs-list.js";
import { patchSyncDot, syncDotHtml, syncDotText } from "../src/graphs-sync-dot.js";
import { GraphsSync } from "../src/graphs-sync.js";
import type { GraphSummary } from "../src/protocol.js";

let hidden = false;
let onScreen = true;

function setHidden(value: boolean): void {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
}

function harness() {
  const send = vi.fn(() => true);
  const onChange = vi.fn();
  const sync = new GraphsSync({ send, onScreen: () => onScreen, onChange });
  return { sync, send, onChange };
}

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  onScreen = true;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
});

describe("GraphsSync", () => {
  it("asks at once when linked and on screen, and not again while one is in flight", () => {
    const { sync, send } = harness();
    sync.setLinked(true);
    expect(send).toHaveBeenCalledTimes(1);
    sync.refresh();
    expect(send).toHaveBeenCalledTimes(1);
    sync.dispose();
  });

  it("asks again 10 s after each reply", () => {
    const { sync, send } = harness();
    sync.setLinked(true);
    sync.reply();
    vi.advanceTimersByTime(9_900);
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledTimes(2);
    sync.dispose();
  });

  it("counts a request with no reply after 15 s as failed, then retries on the 10 s rhythm", () => {
    const { sync, send } = harness();
    sync.setLinked(true);
    vi.advanceTimersByTime(15_000);
    expect(sync.view()).toEqual({ pulsing: false, failed: true });
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(sync.view().failed).toBe(true);
    sync.dispose();
  });

  it("sends nothing while the list is off the screen, the page hidden or the host down", () => {
    const { sync, send } = harness();
    onScreen = false;
    sync.setLinked(true);
    expect(send).not.toHaveBeenCalled();
    onScreen = true;
    setHidden(true);
    sync.refresh();
    expect(send).not.toHaveBeenCalled();
    sync.setLinked(false);
    setHidden(false);
    vi.advanceTimersByTime(60_000);
    expect(send).not.toHaveBeenCalled();
    sync.dispose();
  });

  it("asks at once when the page becomes visible and when the connection returns", () => {
    const { sync, send } = harness();
    setHidden(true);
    sync.setLinked(true);
    expect(send).not.toHaveBeenCalled();
    setHidden(false);
    expect(send).toHaveBeenCalledTimes(1);
    sync.reply();
    sync.setLinked(false);
    sync.setLinked(true);
    expect(send).toHaveBeenCalledTimes(2);
    sync.dispose();
  });

  it("drops a request cut by a disconnection without counting it as failed", () => {
    const { sync, send } = harness();
    sync.setLinked(true);
    sync.setLinked(false);
    vi.advanceTimersByTime(20_000);
    expect(sync.view()).toEqual({ pulsing: false, failed: false });
    sync.setLinked(true);
    expect(send).toHaveBeenCalledTimes(2);
    sync.dispose();
  });

  it("pulses for at least 400 ms, even when the reply is quicker", () => {
    const { sync } = harness();
    sync.setLinked(true);
    expect(sync.view().pulsing).toBe(true);
    vi.advanceTimersByTime(100);
    sync.reply();
    expect(sync.view().pulsing).toBe(true);
    vi.advanceTimersByTime(299);
    expect(sync.view().pulsing).toBe(true);
    vi.advanceTimersByTime(1);
    expect(sync.view().pulsing).toBe(false);
    sync.dispose();
  });

  it("keeps the failure until the next good reply, and reset clears it", () => {
    const { sync } = harness();
    sync.setLinked(true);
    vi.advanceTimersByTime(15_000);
    expect(sync.view().failed).toBe(true);
    sync.reply();
    expect(sync.view().failed).toBe(false);
    // The next request goes out 10 s after the reply, and fails 15 s later.
    vi.advanceTimersByTime(25_000);
    expect(sync.view().failed).toBe(true);
    sync.reset();
    expect(sync.view().failed).toBe(false);
    sync.dispose();
  });
});

describe("sync dot", () => {
  it("reads its state for assistive technology and announces only a failure flip", () => {
    const root = document.createElement("div");
    renderGraphsList(root, [], { onOpen: () => {} }, true, { pulsing: true, failed: false });
    const dot = root.querySelector(".sync-dot") as HTMLElement;
    const live = root.querySelector('.sessions-head [role="status"]') as HTMLElement;
    expect(dot.getAttribute("aria-label")).toBe("Syncing");
    expect(dot.classList.contains("is-pulsing")).toBe(true);
    expect(dot.querySelector("button")).toBeNull();

    patchSyncDot(root, { pulsing: false, failed: true });
    expect(syncDotText({ pulsing: false, failed: true })).toBe("Could not update");
    expect(dot.classList.contains("is-failed")).toBe(true);
    expect(live.textContent).toBe("Could not update");

    patchSyncDot(root, { pulsing: true, failed: true });
    expect(live.textContent).toBe("Could not update");

    patchSyncDot(root, { pulsing: false, failed: false });
    expect(dot.classList.contains("is-failed")).toBe(false);
    expect(dot.getAttribute("aria-label")).toBe("Up to date");
    expect(live.textContent).toBe("Up to date");

    // Initial HTML carries the failure message inside [role="status"].
    expect(syncDotHtml({ pulsing: false, failed: true })).toContain(
      `<span class="sr-only" role="status">Could not update</span>`,
    );
    expect(syncDotHtml({ pulsing: false, failed: false })).toContain(
      `<span class="sr-only" role="status"></span>`,
    );
  });

  it("keeps the list node when a reply brings no change, and repaints when it does", () => {
    const root = document.createElement("div");
    const items = [summary()];
    renderGraphsList(root, items, { onOpen: () => {} }, true);
    const body = root.querySelector(".graphs-body");
    const rowBefore = root.querySelector(".graph-row");
    renderGraphsList(root, [summary()], { onOpen: () => {} }, true);
    expect(root.querySelector(".graphs-body")).toBe(body);
    expect(root.querySelector(".graph-row")).toBe(rowBefore);
    renderGraphsList(root, [summary({ name: "renamed" })], { onOpen: () => {} }, true);
    expect(root.querySelector(".graph-name")?.textContent).toBe("renamed");
  });

  it("holds the pressed row until the press ends", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderGraphsList(root, [summary()], { onOpen: () => {} }, true);
    const pressed = root.querySelector(".graph-row") as HTMLElement;
    pressed.focus();
    root.dispatchEvent(new Event("pointerdown"));
    renderGraphsList(root, [summary(), summary({ id: "g2", name: "second" })], { onOpen: () => {} }, true);
    expect(root.querySelector(".graph-row")).toBe(pressed);
    globalThis.dispatchEvent(new Event("pointerup"));
    vi.advanceTimersByTime(0);
    expect(root.querySelectorAll(".graph-row")).toHaveLength(2);
    root.remove();
  });

  it("ends the press on a release outside the list, so repaints resume", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderGraphsList(root, [summary()], { onOpen: () => {} }, true);
    root.dispatchEvent(new Event("pointerdown"));
    renderGraphsList(root, [summary(), summary({ id: "g2", name: "second" })], { onOpen: () => {} }, true);
    expect(root.querySelectorAll(".graph-row")).toHaveLength(1);
    // Released on the page, not inside the list: the window hears it.
    globalThis.dispatchEvent(new Event("pointerup"));
    vi.advanceTimersByTime(0);
    expect(root.querySelectorAll(".graph-row")).toHaveLength(2);
    root.remove();
  });
});

function summary(overrides: Partial<GraphSummary> = {}): GraphSummary {
  return {
    id: "g1",
    name: "palette-loop",
    status: "running",
    blocked: false,
    done: 1,
    total: 4,
    current_spec: "",
    workdir: "",
    updated_at: 0,
    ...overrides,
  } as GraphSummary;
}
