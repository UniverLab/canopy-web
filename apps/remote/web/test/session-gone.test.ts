// SPDX-License-Identifier: Apache-2.0
// The "That session is gone." note: armed when a message's gone session
// opens the sessions home, shown by the next paint of that home, once.
import { afterEach, describe, expect, it } from "vitest";
import { armSessionGoneNote, SESSION_GONE_MESSAGE, takeSessionGoneNote } from "../src/session-gone.js";
import { renderSessions } from "../src/sessions.js";

const callbacks = { onOpen: () => {}, onNew: () => {} };

afterEach(() => {
  takeSessionGoneNote();
  document.body.innerHTML = "";
});

describe("session gone note", () => {
  it("paints nothing until armed, then shows the note on the next home paint, once", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, [], 0, callbacks, undefined, true, false);
    expect(root.querySelector('[role="status"]')).toBeNull();
    armSessionGoneNote();
    renderSessions(root, [], 0, callbacks, undefined, true, false);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("That session is gone.");
    expect(root.textContent).toContain(SESSION_GONE_MESSAGE);
    renderSessions(root, [], 0, callbacks, undefined, true, false);
    expect(root.querySelector('[role="status"]')).toBeNull();
  });

  it("takes the markup empty when not armed", () => {
    expect(takeSessionGoneNote()).toBe("");
  });
});
