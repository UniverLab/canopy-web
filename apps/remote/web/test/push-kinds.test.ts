// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KINDS_TIMEOUT_MS, PushKinds, SAVE_FAILED_NOTE } from "../src/push-kinds.js";
import { buildPushPrefsSet, parsePushPrefs, PREF_KINDS } from "../src/push-protocol.js";
import type { PushPrefs } from "../src/push-protocol.js";
import { PushController } from "../src/push.js";

const ALL_ON: PushPrefs = {
  graph_approval: true,
  graph_blocked: true,
  graph_failed: true,
  graph_completed: true,
  file_received: true,
  agent_message: true,
};

interface Sent {
  t: string;
  req?: string;
  kinds?: Record<string, boolean>;
}

function harness(send: () => boolean = () => true) {
  const sent: Sent[] = [];
  let changes = 0;
  const kinds = new PushKinds({
    send: (data) => {
      sent.push(JSON.parse(data) as Sent);
      return send();
    },
    onChange: () => {
      changes += 1;
    },
  });
  return { kinds, sent, changes: () => changes };
}

/** The req of the newest frame the page sent. */
function lastReq(sent: Sent[]): string {
  const req = sent[sent.length - 1]?.req;
  if (typeof req !== "string") {
    throw new Error("no request sent");
  }
  return req;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parsePushPrefs", () => {
  it("reads a full answer into one boolean per kind", () => {
    const reply = parsePushPrefs({ t: "push_prefs", req: "r1", kinds: ALL_ON });
    expect(reply).toEqual({ req: "r1", kinds: ALL_ON });
  });

  it("answers null kinds when any kind is missing or not a boolean", () => {
    const missing = { ...ALL_ON } as Partial<PushPrefs>;
    delete missing.file_received;
    expect(parsePushPrefs({ t: "push_prefs", req: "r1", kinds: missing })?.kinds).toBeNull();
    const text = { ...ALL_ON, graph_failed: "yes" };
    expect(parsePushPrefs({ t: "push_prefs", req: "r1", kinds: text })?.kinds).toBeNull();
    expect(parsePushPrefs({ t: "push_prefs", req: "r1" })?.kinds).toBeNull();
  });

  it("shows no kind the host's list lacks: agent_message is optional, the rest stay required", () => {
    const hostWithout: PushPrefs = { ...ALL_ON };
    delete hostWithout.agent_message;
    expect(parsePushPrefs({ t: "push_prefs", req: "r1", kinds: hostWithout })).toEqual({ req: "r1", kinds: hostWithout });
    expect(parsePushPrefs({ t: "push_prefs", req: "r1", kinds: { ...hostWithout, file_received: 1 } })?.kinds).toBeNull();
  });

  it("is null for other frames and for a frame without a req", () => {
    expect(parsePushPrefs({ t: "push_key", req: "r1", kinds: ALL_ON })).toBeNull();
    expect(parsePushPrefs({ t: "push_prefs", kinds: ALL_ON })).toBeNull();
    expect(parsePushPrefs(null)).toBeNull();
  });

  it("lists the six switchable kinds, never push_enabled", () => {
    expect([...PREF_KINDS].sort()).toEqual(Object.keys(ALL_ON).sort());
    expect(PREF_KINDS).not.toContain("push_enabled");
  });
});

describe("buildPushPrefsSet", () => {
  it("carries only the kind it moves", () => {
    const frame = JSON.parse(buildPushPrefsSet("r9", "graph_failed", false)) as Sent;
    expect(frame).toEqual({ t: "push_prefs_set", req: "r9", kinds: { graph_failed: false } });
    expect(Object.keys(frame.kinds ?? {})).toHaveLength(1);
  });
});

describe("PushKinds load", () => {
  it("asks the shown host once and paints its answer", () => {
    const { kinds, sent } = harness();
    kinds.show("host-a");
    expect(sent.map((f) => f.t)).toEqual(["push_prefs"]);
    expect(kinds.model().status).toBe("loading");
    kinds.handlePrefs({ req: lastReq(sent), kinds: { ...ALL_ON, graph_blocked: false } });
    expect(kinds.model()).toMatchObject({ status: "ready", saving: false, note: null });
    expect(kinds.model().kinds?.graph_blocked).toBe(false);
    kinds.show("host-a");
    expect(sent).toHaveLength(1);
  });

  it("fails after 10 s of silence", () => {
    const { kinds, sent, changes } = harness();
    kinds.show("host-a");
    vi.advanceTimersByTime(KINDS_TIMEOUT_MS - 1);
    expect(kinds.model().status).toBe("loading");
    vi.advanceTimersByTime(1);
    expect(kinds.model()).toMatchObject({ status: "failed", kinds: null });
    expect(changes()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("fails at once when the frame cannot be sent", () => {
    const { kinds } = harness(() => false);
    kinds.show("host-a");
    expect(kinds.model().status).toBe("failed");
  });

  it("fails on a malformed answer and retry asks again", () => {
    const { kinds, sent } = harness();
    kinds.show("host-a");
    kinds.handlePrefs({ req: lastReq(sent), kinds: null });
    expect(kinds.model().status).toBe("failed");
    kinds.retry();
    expect(sent.map((f) => f.t)).toEqual(["push_prefs", "push_prefs"]);
    kinds.handlePrefs({ req: lastReq(sent), kinds: ALL_ON });
    expect(kinds.model().status).toBe("ready");
  });

  it("ignores an answer that belongs to a host no longer shown", () => {
    const { kinds, sent } = harness();
    kinds.show("host-a");
    const oldReq = lastReq(sent);
    kinds.show("host-b");
    kinds.handlePrefs({ req: oldReq, kinds: { ...ALL_ON, file_received: false } });
    expect(kinds.model().status).toBe("loading");
    expect(kinds.model().kinds).toBeNull();
  });

  it("answers an error frame for its own request only", () => {
    const { kinds, sent } = harness();
    kinds.show("host-a");
    expect(kinds.handleError("someone-else")).toBe(false);
    expect(kinds.handleError(null)).toBe(false);
    expect(kinds.handleError(lastReq(sent))).toBe(true);
    expect(kinds.model().status).toBe("failed");
  });
});

describe("PushKinds hide", () => {
  it("asks the host again when the section is shown again for the same host", () => {
    const { kinds, sent } = harness();
    kinds.show("host-a");
    kinds.handlePrefs({ req: lastReq(sent), kinds: ALL_ON });
    kinds.hide();
    kinds.show("host-a");
    expect(sent.map((f) => f.t)).toEqual(["push_prefs", "push_prefs"]);
    expect(kinds.model()).toMatchObject({ status: "loading", kinds: null });
  });
});

describe("PushKinds save", () => {
  function ready(canSend: { on: boolean } = { on: true }) {
    const made = harness(() => canSend.on);
    made.kinds.show("host-a");
    made.kinds.handlePrefs({ req: lastReq(made.sent), kinds: ALL_ON });
    return made;
  }

  it("moves one switch at once and paints the host's full answer", () => {
    const { kinds, sent } = ready();
    kinds.set("file_received", false);
    expect(sent.at(-1)).toMatchObject({ t: "push_prefs_set", kinds: { file_received: false } });
    expect(Object.keys(sent.at(-1)?.kinds ?? {})).toEqual(["file_received"]);
    expect(kinds.model()).toMatchObject({ saving: true, kinds: { ...ALL_ON, file_received: false } });
    kinds.handlePrefs({ req: lastReq(sent), kinds: { ...ALL_ON, file_received: false } });
    expect(kinds.model()).toMatchObject({ saving: false, note: null });
  });

  it("reverts the switch and says so when the host refuses", () => {
    const { kinds, sent } = ready();
    kinds.set("graph_approval", false);
    expect(kinds.handleError(lastReq(sent))).toBe(true);
    expect(kinds.model()).toMatchObject({ saving: false, note: SAVE_FAILED_NOTE });
    expect(kinds.model().kinds?.graph_approval).toBe(true);
  });

  it("reverts after 10 s of silence", () => {
    const { kinds } = ready();
    kinds.set("graph_failed", false);
    vi.advanceTimersByTime(KINDS_TIMEOUT_MS);
    expect(kinds.model()).toMatchObject({ saving: false, note: SAVE_FAILED_NOTE });
    expect(kinds.model().kinds?.graph_failed).toBe(true);
  });

  it("reverts at once when the save cannot be sent", () => {
    const canSend = { on: true };
    const made = ready(canSend);
    canSend.on = false;
    made.kinds.set("graph_completed", false);
    expect(made.kinds.model()).toMatchObject({ saving: false, note: SAVE_FAILED_NOTE });
    expect(made.kinds.model().kinds?.graph_completed).toBe(true);
  });

  it("ignores a second change while a save is in flight", () => {
    const { kinds, sent } = ready();
    kinds.set("graph_blocked", false);
    kinds.set("graph_failed", false);
    expect(sent.filter((f) => f.t === "push_prefs_set")).toHaveLength(1);
    expect(kinds.model().kinds?.graph_failed).toBe(true);
  });

  it("ignores a change while the choices are still loading", () => {
    const { kinds, sent } = harness();
    kinds.show("host-a");
    kinds.set("graph_blocked", false);
    expect(sent.map((f) => f.t)).toEqual(["push_prefs"]);
  });

  it("ignores a save answer that comes after the host changed", () => {
    const { kinds, sent } = ready();
    kinds.set("graph_blocked", false);
    const saveReq = lastReq(sent);
    kinds.show("host-b");
    kinds.handlePrefs({ req: saveReq, kinds: { ...ALL_ON, graph_blocked: false } });
    expect(kinds.model().status).toBe("loading");
  });

  it("ignores a save answer from before the host changed away and back", () => {
    const { kinds, sent } = ready();
    kinds.set("graph_blocked", false);
    const saveReq = lastReq(sent);
    kinds.show("host-b");
    kinds.show("host-a");
    kinds.handlePrefs({ req: saveReq, kinds: { ...ALL_ON, graph_blocked: false } });
    expect(kinds.model().status).toBe("loading");
    expect(kinds.model().kinds).toBeNull();
    expect(kinds.model().saving).toBe(false);
  });
});

describe("PushController kinds gate", () => {
  it("hides the switches without the push_kinds feature", () => {
    const controller = new PushController({ send: () => true, onChange: () => {} });
    controller.handleHello(["push"], true);
    expect(controller.kindsFor("host-a")).toBeNull();
    expect(controller.kinds.model().status).toBe("loading");
  });

  it("hides the switches while push is off for this device", () => {
    const sent: string[] = [];
    const controller = new PushController({
      send: (data) => {
        sent.push(data);
        return true;
      },
      onChange: () => {},
    });
    controller.handleHello(["push", "push_kinds"], true);
    expect(controller.kindsFor("host-a")).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("keeps the shown choices when push goes off, so turning on again shows them", () => {
    const sent: string[] = [];
    const controller = new PushController({
      send: (data) => {
        sent.push(data);
        return true;
      },
      onChange: () => {},
    });
    controller.handleHello(["push", "push_kinds"], true);
    controller.kinds.show("host-a");
    const before = controller.kinds.model();
    expect(controller.kindsFor("host-a")).toBeNull();
    expect(controller.kinds.model()).toBe(before);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0] ?? "{}")).toMatchObject({ t: "push_prefs" });
  });
});
