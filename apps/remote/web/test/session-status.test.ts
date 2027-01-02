// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from "vitest";
import type { SessionItem } from "../src/protocol.js";
import {
  WORKING_WINDOW_MS,
  cardHarness,
  cardStatus,
  nextWorkingExpiryMs,
  resetCardNotes,
  workdirTwoSegments,
} from "../src/session-status.js";

function session(overrides: Partial<SessionItem> = {}): SessionItem {
  return {
    id: "smoke",
    name: "smoke",
    cli: "muse",
    model: "spark",
    workdir: "/home/u/demo",
    status: "running",
    kind: "agent",
    lastOutputAt: 1_000,
    ...overrides,
  };
}

describe("cardStatus", () => {
  beforeEach(() => {
    resetCardNotes();
  });

  it("shows Quiet on a fresh load and on repeated identical timestamps", () => {
    const item = session({ lastOutputAt: 9_999_999_999 });
    expect(cardStatus(item, { exitCode: null, connected: true, nowMs: 100_000 })).toEqual({
      status: "quiet",
      label: "Quiet",
    });
    expect(nextWorkingExpiryMs(100_000)).toBeNull();
    expect(cardStatus(item, { exitCode: null, connected: true, nowMs: 101_000 })).toEqual({
      status: "quiet",
      label: "Quiet",
    });
    expect(nextWorkingExpiryMs(101_000)).toBeNull();
  });

  it("marks Working only after a change is noted and settles back to Quiet after 12s", () => {
    // Host timestamps are far from the browser clock: never compared against nowMs.
    cardStatus(session({ lastOutputAt: 500 }), { exitCode: null, connected: true, nowMs: 10_000 });
    expect(
      cardStatus(session({ lastOutputAt: 501 }), { exitCode: null, connected: true, nowMs: 10_500 }),
    ).toEqual({
      status: "working",
      label: "Working",
    });
    expect(nextWorkingExpiryMs(10_500)).toBe(WORKING_WINDOW_MS);
    expect(nextWorkingExpiryMs(10_500 + WORKING_WINDOW_MS - 250)).toBe(250);
    expect(
      cardStatus(session({ lastOutputAt: 501 }), {
        exitCode: null,
        connected: true,
        nowMs: 10_500 + WORKING_WINDOW_MS - 1,
      }).status,
    ).toBe("working");
    expect(
      cardStatus(session({ lastOutputAt: 501 }), {
        exitCode: null,
        connected: true,
        nowMs: 10_500 + WORKING_WINDOW_MS,
      }),
    ).toEqual({
      status: "quiet",
      label: "Quiet",
    });
    expect(nextWorkingExpiryMs(10_500 + WORKING_WINDOW_MS)).toBeNull();
  });

  it("reports non-zero exits as Error and zero exits as Quiet", () => {
    expect(
      cardStatus(session({ status: "exited" }), { exitCode: 2, connected: true, nowMs: 10_000 }),
    ).toEqual({
      status: "error",
      label: "Exited with code 2",
    });
    expect(
      cardStatus(session({ status: "exited" }), { exitCode: 0, connected: true, nowMs: 10_000 }),
    ).toEqual({
      status: "quiet",
      label: "Quiet",
    });
  });

  it("reports Disconnected for every card when the link is down", () => {
    expect(
      cardStatus(session({ status: "exited" }), { exitCode: 2, connected: false, nowMs: 10_000 }),
    ).toEqual({
      status: "disconnected",
      label: "Disconnected",
    });
  });

  it("keeps the last two workdir segments", () => {
    expect(workdirTwoSegments("/home/u/demo/")).toBe("u/demo");
    expect(workdirTwoSegments("/tmp")).toBe("tmp");
    expect(workdirTwoSegments("/")).toBe("/");
  });

  it("names a terminal without a cli as its shell, never session", () => {
    expect(cardHarness(session({ kind: "terminal", cli: "", model: "" }))).toBe("shell");
    expect(cardHarness(session({ kind: "terminal", cli: "bash", model: "" }))).toBe("bash");
  });

  it("names an agent by its cli, then its model", () => {
    expect(cardHarness(session({ kind: "agent", cli: "claude", model: "" }))).toBe("claude");
    expect(cardHarness(session({ kind: "agent", cli: "", model: "spark" }))).toBe("spark");
  });
});
