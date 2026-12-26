// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import {
  OPEN_TIMEOUT_MS,
  SESSION_EXPIRED_CLOSE_CODE,
  parseHostsList,
  relayCloseMessage,
} from "../src/relay.js";
import type { RelayFrame } from "../src/relay.js";
import { connectRelay, createRelayHarness } from "./fakes.js";

describe("RelaySocket", () => {
  it("connects once and sends JSON envelopes", async () => {
    const harness = createRelayHarness();
    const ws = await connectRelay(harness);
    expect(harness.relay.connected).toBe(true);
    harness.relay.send("h:abc", { t: "offer" });
    expect(ws.envelopes()).toEqual([{ to: "h:abc", body: { t: "offer" } }]);
  });

  it("joins a pending connect and reuses an open socket", async () => {
    const harness = createRelayHarness();
    const first = harness.relay.connect();
    const second = harness.relay.connect();
    harness.latest().open();
    await first;
    await second;
    await harness.relay.connect();
    expect(harness.sockets).toHaveLength(1);
  });

  it("delivers incoming frames and ignores garbage", async () => {
    const harness = createRelayHarness();
    await connectRelay(harness);
    const frames: RelayFrame[] = [];
    harness.relay.onFrame((frame) => frames.push(frame));
    const ws = harness.latest();
    ws.receive("h:abc", { t: "answer" });
    ws.receiveRaw("not json");
    ws.receiveRaw(JSON.stringify({ noFrom: true }));
    ws.receiveRaw(JSON.stringify({ from: 42, body: {} }));
    expect(frames).toEqual([{ from: "h:abc", body: { t: "answer" } }]);
  });

  it("rejects when the socket fails before opening", async () => {
    const harness = createRelayHarness();
    const pending = harness.relay.connect();
    harness.latest().fail();
    await expect(pending).rejects.toThrow("Could not reach the relay");
    expect(harness.relay.connected).toBe(false);
  });

  it("rejects a connect stalled past the open timeout", async () => {
    vi.useFakeTimers();
    try {
      const harness = createRelayHarness();
      const pending = harness.relay.connect();
      const verdict = pending.then(
        () => "opened",
        (err: unknown) => (err as Error).message,
      );
      await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS);
      expect(await verdict).toBe("Could not reach the relay");
      expect(harness.latest().readyState).toBe(3);
      expect(harness.relay.connecting).toBe(false);
      expect(harness.relay.connected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a pre-open close with that code's message and never opens", async () => {
    const cases: Array<[number, string]> = [
      [4000, "Replaced by a newer connection"],
      [4003, "access revoked"],
      [4008, "Too many devices connected"],
      [4009, "Too many attempts, try again later"],
      [4401, "Session expired"],
      [1013, "Relay is busy, try again"],
      [1006, "Could not reach the relay"],
    ];
    for (const [code, message] of cases) {
      const harness = createRelayHarness();
      const pending = harness.relay.connect();
      harness.latest().close(code);
      await expect(pending).rejects.toThrow(message);
      expect(harness.relay.connected).toBe(false);
      expect(harness.relay.connecting).toBe(false);
    }
  });

  it("notifies close subscribers", async () => {
    const harness = createRelayHarness();
    await connectRelay(harness);
    let closed = 0;
    harness.relay.onClose(() => {
      closed += 1;
    });
    harness.latest().close();
    expect(closed).toBe(1);
    expect(harness.relay.connected).toBe(false);
  });

  it("refuses to send while disconnected", () => {
    const harness = createRelayHarness();
    expect(() => harness.relay.send("h:abc", {})).toThrow("Relay is not connected");
    expect(harness.relay.trySend("h:abc", {})).toBe(false);
  });
});

describe("relayCloseMessage", () => {
  it("names the session-expiry close", () => {
    expect(SESSION_EXPIRED_CLOSE_CODE).toBe(4401);
    expect(relayCloseMessage(SESSION_EXPIRED_CLOSE_CODE)).toBe("Session expired");
  });

  it("maps each close code to its own message", () => {
    expect(relayCloseMessage(4000)).toBe("Replaced by a newer connection");
    expect(relayCloseMessage(4003)).toBe("access revoked");
    expect(relayCloseMessage(4008)).toBe("Too many devices connected");
    expect(relayCloseMessage(4009)).toBe("Too many attempts, try again later");
    expect(relayCloseMessage(4401)).toBe("Session expired");
    expect(relayCloseMessage(1013)).toBe("Relay is busy, try again");
  });

  it("falls back to the generic failure for every other code", () => {
    for (const code of [0, 1000, 1001, 1005, 1006, 1011, 4500]) {
      expect(relayCloseMessage(code)).toBe("Could not reach the relay");
    }
  });
});

describe("RelaySocket replaced-socket handling", () => {
  // A real browser delivers the old socket's close asynchronously; the
  // fake fires it synchronously, so defer it to simulate a late arrival.
  function deferClose(harness: { latest: () => { close: () => void; readyState: number } }): void {
    const ws = harness.latest();
    ws.close = () => {
      ws.readyState = 3;
    };
  }

  it("close-while-connecting opens a fresh socket on the next connect", async () => {
    const harness = createRelayHarness();
    const first = harness.relay.connect();
    deferClose(harness);
    harness.relay.close();
    await expect(first).rejects.toThrow("Could not reach the relay");
    const second = harness.relay.connect();
    expect(harness.sockets).toHaveLength(2);
    harness.latest().open();
    await second;
    expect(harness.relay.connected).toBe(true);
  });

  it.each([1006, 4000, 4003])("ignores a late %i close from a replaced socket", async (code) => {
    const harness = createRelayHarness();
    const first = harness.relay.connect();
    const old = harness.latest();
    deferClose(harness);
    harness.relay.close();
    await expect(first).rejects.toThrow("Could not reach the relay");
    let closed = 0;
    harness.relay.onClose(() => {
      closed += 1;
    });
    const second = harness.relay.connect();
    old.onclose?.(new CloseEvent("close", { code }));
    expect(closed).toBe(0);
    expect(harness.relay.connecting).toBe(true);
    harness.latest().open();
    await second;
    expect(closed).toBe(0);
    expect(harness.relay.connected).toBe(true);
  });

  it("still reports a late session-expiry close from a replaced socket", async () => {
    const harness = createRelayHarness();
    const first = harness.relay.connect();
    const old = harness.latest();
    deferClose(harness);
    harness.relay.close();
    await expect(first).rejects.toThrow("Could not reach the relay");
    const codes: number[] = [];
    harness.relay.onClose((ev) => {
      codes.push(ev.code);
    });
    const second = harness.relay.connect();
    old.onclose?.(new CloseEvent("close", { code: SESSION_EXPIRED_CLOSE_CODE }));
    expect(codes).toEqual([SESSION_EXPIRED_CLOSE_CODE]);
    harness.latest().open();
    await second;
    expect(harness.relay.connected).toBe(true);
  });

  it("ignores open and frames from a replaced socket", async () => {
    const harness = createRelayHarness();
    const first = harness.relay.connect();
    const old = harness.latest();
    deferClose(harness);
    harness.relay.close();
    await expect(first).rejects.toThrow("Could not reach the relay");
    const frames: RelayFrame[] = [];
    harness.relay.onFrame((frame) => frames.push(frame));
    const second = harness.relay.connect();
    old.onopen?.(new Event("open"));
    expect(harness.relay.connecting).toBe(true);
    old.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify({ from: "h:abc", body: {} }) }),
    );
    expect(frames).toEqual([]);
    harness.latest().open();
    await second;
    expect(harness.relay.connected).toBe(true);
  });
});

describe("parseHostsList", () => {
  it("parses the relay hosts notice", () => {
    expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A" }] })).toEqual([
      { host_id: "a", label: "A" },
    ]);
  });

  it("drops malformed items and rejects other bodies", () => {
    expect(
      parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A" }, "junk", { host_id: "b" }] }),
    ).toEqual([{ host_id: "a", label: "A" }]);
    expect(parseHostsList({ t: "error", code: "no_target" })).toBeNull();
    expect(parseHostsList(null)).toBeNull();
    expect(parseHostsList({ t: "hosts" })).toBeNull();
  });
});

describe("parseHostsList host state", () => {
  it("keeps needs_login so the page can name the fix", () => {
    expect(
      parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A", state: "needs_login" }] }),
    ).toEqual([{ host_id: "a", label: "A", state: "needs_login" }]);
  });

  it("drops bogus, non-string or missing states", () => {
    expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A" }] })).toEqual([
      { host_id: "a", label: "A" },
    ]);
    expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A", state: "online" }] })).toEqual([
      { host_id: "a", label: "A" },
    ]);
    expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A", state: 42 }] })).toEqual([
      { host_id: "a", label: "A" },
    ]);
    expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A", state: null }] })).toEqual([
      { host_id: "a", label: "A" },
    ]);
  });
});

describe("parseHostsList mcp flag", () => {
  it("keeps mcp only when the relay sends exactly true", () => {
    expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A", mcp: true }] })).toEqual([
      { host_id: "a", label: "A", mcp: true },
    ]);
    for (const mcp of [false, "true", 1, null]) {
      expect(parseHostsList({ t: "hosts", items: [{ host_id: "a", label: "A", mcp }] })).toEqual([
        { host_id: "a", label: "A" },
      ]);
    }
  });
});
