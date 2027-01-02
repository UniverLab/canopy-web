// SPDX-License-Identifier: Apache-2.0
// The push registration failure wording: Brave's privacy fix, the
// passthrough of messages that already say what to do, and the generic
// guidance that names the failure instead of a bare error code.
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatPushRegistrationError, isBraveBrowser } from "../src/push-failure.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function brave(on: boolean): void {
  if (on) {
    vi.stubGlobal("navigator", { brave: {} });
  } else {
    vi.stubGlobal("navigator", {});
  }
}

describe("isBraveBrowser", () => {
  it("is true only while the browser reports brave", () => {
    brave(true);
    expect(isBraveBrowser()).toBe(true);
    brave(false);
    expect(isBraveBrowser()).toBe(false);
  });
});

describe("formatPushRegistrationError", () => {
  it("names the Brave privacy setting and the restart for a push service error", () => {
    brave(true);
    const note = formatPushRegistrationError("push service error: bad sender");
    expect(note).toContain("brave://settings/privacy");
    expect(note).toContain("Use Google services for push messaging");
    expect(note).toContain("restart the browser");
  });

  it("does not give the Brave fix to another browser for the same failure", () => {
    brave(false);
    const note = formatPushRegistrationError("push service error: bad sender");
    expect(note).not.toContain("brave://settings/privacy");
    expect(note).toContain("push service error: bad sender");
  });

  it("leaves a message with specific actionable guidance untouched", () => {
    brave(true);
    for (const raw of [
      "Notifications are blocked for this site. Allow them in the browser's site settings, then try again.",
      "The permission prompt was dismissed. Tap again to allow notifications.",
    ]) {
      expect(formatPushRegistrationError(raw)).toBe(raw);
    }
  });

  it("leaves the controller's own retry guidance untouched", () => {
    brave(false);
    for (const raw of [
      "Notifications could not start in this browser. Try again.",
      "The host did not answer. Try again.",
      "The connection closed. Try again.",
    ]) {
      expect(formatPushRegistrationError(raw)).toBe(raw);
    }
  });

  it("adds context when an error names no next step", () => {
    brave(false);
    const note = formatPushRegistrationError("subscribe failed");
    expect(note).toContain("subscribe failed");
    expect(note).toContain("Check browser notification settings and try again.");
  });

  it("names the failure and the next step instead of a bare error code", () => {
    brave(false);
    const note = formatPushRegistrationError("boom-500");
    expect(note).toContain("boom-500");
    expect(note).toContain("Could not register for push notifications");
    expect(note).toContain("Check browser notification settings and try again.");
    expect(note.length).toBeGreaterThan("boom-500".length + 10);
  });
});
