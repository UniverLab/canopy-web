// SPDX-License-Identifier: Apache-2.0
// A message's session: a listed session shows; a gone one opens the sessions
// home and leaves the "That session is gone." note for its next paint.
import { afterEach, describe, expect, it, vi } from "vitest";
import { openMessageSession } from "../src/session-open.js";
import { renderSessions } from "../src/sessions.js";
import { SESSION_GONE_MESSAGE, takeSessionGoneNote } from "../src/session-gone.js";

afterEach(() => {
  takeSessionGoneNote();
  document.body.innerHTML = "";
});

describe("openMessageSession", () => {
  it("shows a listed session and leaves no note", () => {
    const showSession = vi.fn();
    const showSessions = vi.fn();
    expect(openMessageSession("s1", { isKnown: () => true, showSession, showSessions })).toBe(true);
    expect(showSession).toHaveBeenCalledWith("s1");
    expect(showSessions).not.toHaveBeenCalled();
    expect(takeSessionGoneNote()).toBe("");
  });

  it("opens the sessions home with the note for a gone session, and the note paints once", () => {
    const showSession = vi.fn();
    const showSessions = vi.fn();
    expect(openMessageSession("gone", { isKnown: () => false, showSession, showSessions })).toBe(true);
    expect(showSession).not.toHaveBeenCalled();
    expect(showSessions).toHaveBeenCalledTimes(1);
    // The home's next paint shows the note.
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, [], 0, { onOpen: () => {}, onNew: () => {} }, undefined, true, false);
    expect(root.querySelector('[role="status"]')?.textContent).toBe(SESSION_GONE_MESSAGE);
    renderSessions(root, [], 0, { onOpen: () => {}, onNew: () => {} }, undefined, true, false);
    expect(root.querySelector('[role="status"]')).toBeNull();
  });
});
