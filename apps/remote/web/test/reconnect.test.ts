// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateDeviceKey } from "../src/crypto.js";
import type { DeviceKey } from "../src/crypto.js";
import { clearTurnCache } from "../src/peer.js";
import type { TurnFetcher } from "../src/peer.js";
import {
  ConnectionManager,
  RESTART_EXHAUSTED_BACKOFF_SECONDS,
  documentVisibility,
} from "../src/reconnect.js";
import { ICE_RESTART_DELAY_MS } from "../src/ice-restart.js";
import type { Network } from "../src/reconnect.js";
import {
  createPeerHarness,
  createRelayHarness,
  createTestHost,
  createTurnFetcher,
  createVisibilityHarness,
  signTestAnswer,
} from "./fakes.js";
import type { PeerHarness, RelayHarness, TestHost, VisibilityHarness } from "./fakes.js";

const ANSWER_SDP = "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n";

// Real clock and delay, captured before any test fakes the timers. The waits
// below are bounded by real time (WebCrypto runs on the threadpool, so a
// fixed number of fake-clock pumps flakes under parallel load) while the
// fake clock itself only advances via explicit `advanceTimersByTime` calls.
const realSetTimeout = globalThis.setTimeout;
const realDateNow = Date.now;
const WAIT_MS = 4000;

const realDelay = () =>
  new Promise<void>((resolve) => {
    realSetTimeout(resolve, 0);
  });

async function pump(): Promise<void> {
  await realDelay();
  await vi.advanceTimersByTimeAsync(0);
}

interface ManagerSetup {
  relayHarness: RelayHarness;
  peerHarness: PeerHarness;
  visibility: VisibilityHarness;
  device: DeviceKey;
  host: TestHost;
  states: string[];
  manager: ConnectionManager;
}

let active: ManagerSetup | null = null;

beforeEach(() => {
  clearTurnCache();
  vi.useFakeTimers();
});

afterEach(() => {
  active?.manager.stop();
  active = null;
  vi.useRealTimers();
});

interface NetworkHarness {
  network: Network;
  goOnline: () => void;
}

function createNetworkHarness(): NetworkHarness {
  const listeners = new Set<() => void>();
  return {
    network: {
      onOnline: (callback: () => void) => {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
    },
    goOnline: () => {
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

async function createManager(fetchTurn?: TurnFetcher, network?: Network): Promise<ManagerSetup> {
  const relayHarness = createRelayHarness();
  const peerHarness = createPeerHarness();
  const turn = createTurnFetcher();
  const visibility = createVisibilityHarness(true);
  const device = await generateDeviceKey();
  const host = await createTestHost("canopy");
  const states: string[] = [];
  const manager = new ConnectionManager({
    relay: relayHarness.relay,
    host: host.record,
    device,
    fetchTurn: fetchTurn ?? turn.fetchTurn,
    createConnection: peerHarness.factory,
    visibility: visibility.visibility,
    network,
  });
  manager.onState((state) => states.push(state));
  active = { relayHarness, peerHarness, visibility, device, host, states, manager };
  return active;
}

async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

function offerCount(setup: ManagerSetup): number {
  return setup.relayHarness.sockets
    .flatMap((socket) => socket.envelopes())
    .filter((e) => e.body.t === "offer").length;
}

async function waitForOffers(setup: ManagerSetup, n: number): Promise<void> {
  const deadline = realDateNow() + WAIT_MS;
  while (offerCount(setup) < n) {
    if (realDateNow() > deadline) {
      throw new Error(`only ${offerCount(setup)} offers sent, wanted ${n}`);
    }
    await pump();
  }
}

async function startAndOffer(setup: ManagerSetup): Promise<void> {
  setup.manager.start();
  await settle(5);
  setup.relayHarness.latest().open();
  await waitForOffers(setup, 1);
}

async function dropChannel(setup: ManagerSetup): Promise<void> {
  setup.peerHarness.latest().firstChannel().close();
  await settle(10);
}

async function completeHandshake(setup: ManagerSetup): Promise<void> {
  const offers = setup.relayHarness.sockets
    .flatMap((socket) => socket.envelopes())
    .filter((e) => e.body.t === "offer");
  const last = offers[offers.length - 1];
  if (!last) {
    throw new Error("no offer to answer");
  }
  const sig = await signTestAnswer(
    setup.host.privateKey,
    setup.device.deviceId,
    (last.body as unknown as { sig: string }).sig,
    ANSWER_SDP,
  );
  setup.relayHarness.latest().receive(`h:${setup.host.record.host_id}`, {
    t: "answer",
    sdp: ANSWER_SDP,
    sig,
  });
  const deadline = realDateNow() + WAIT_MS;
  while (!setup.peerHarness.latest().remoteDescription) {
    if (realDateNow() > deadline) {
      throw new Error("remote description was never set");
    }
    await pump();
  }
  setup.peerHarness.latest().firstChannel().remoteOpen();
  await settle(10);
}

const lastState = (setup: ManagerSetup): string => {
  const state = setup.states[setup.states.length - 1];
  if (state === undefined) {
    throw new Error("no states emitted");
  }
  return state;
};

describe("ConnectionManager", () => {
  it("retries with backoff 1, 2, 4, 8, 16, 30, 30", async () => {
    const setup = await createManager();
    setup.manager.start();
    await settle(5);
    setup.relayHarness.latest().open();
    const delays = [1, 2, 4, 8, 16, 30, 30];
    for (let attempt = 0; attempt < delays.length; attempt += 1) {
      await waitForOffers(setup, attempt + 1);
      await dropChannel(setup);
      expect(lastState(setup)).toBe(`retrying in ${delays[attempt]}s`);
      await vi.advanceTimersByTimeAsync((delays[attempt] ?? 30) * 1000);
      expect(lastState(setup)).toBe("connecting");
    }
    await waitForOffers(setup, delays.length + 1);
  });

  it("counts down retrying in Ns each second", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
    await vi.advanceTimersByTimeAsync(1000);
    await waitForOffers(setup, 2);
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 2s");
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastState(setup)).toBe("retrying in 1s");
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastState(setup)).toBe("connecting");
  });

  it("pauses while hidden and retries at once on visible", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
    setup.visibility.setVisible(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(offerCount(setup)).toBe(1);
    expect(lastState(setup)).toBe("retrying in 1s");
    setup.visibility.setVisible(true);
    expect(lastState(setup)).toBe("connecting");
    await waitForOffers(setup, 2);
  });

  it("waits 5s on ICE disconnected before retrying", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    expect(lastState(setup)).toBe("connected");
    setup.peerHarness.latest().setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(4999);
    expect(lastState(setup)).toBe("connected");
    await vi.advanceTimersByTimeAsync(1);
    expect(lastState(setup)).toBe("retrying in 1s");
  });

  it("stays connected when ICE recovers within the grace period", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    setup.peerHarness.latest().setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(4000);
    setup.peerHarness.latest().setConnectionState("connected");
    await vi.advanceTimersByTimeAsync(10000);
    expect(lastState(setup)).toBe("connected");
    expect(offerCount(setup)).toBe(1);
  });

  it("retries on ICE failed during the handshake", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    setup.peerHarness.latest().setConnectionState("failed");
    await settle(10);
    expect(lastState(setup)).toBe("retrying in 1s");
    await vi.advanceTimersByTimeAsync(1000);
    await waitForOffers(setup, 2);
  });

  it("retries at once on ICE failed", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    setup.peerHarness.latest().setConnectionState("failed");
    await settle(5);
    expect(lastState(setup)).toBe("retrying in 1s");
  });

  it.each([
    ["busy", "Too many devices connected"],
    ["unknown_device", "This browser is no longer paired"],
    ["stale", "Clock skew: check this device's time"],
  ])("stops on connect_fail %s without retrying", async (reason, message) => {
    const setup = await createManager();
    await startAndOffer(setup);
    setup.relayHarness.latest().receive(`h:${setup.host.record.host_id}`, {
      t: "connect_fail",
      reason,
    });
    await settle(10);
    expect(lastState(setup)).toBe(`failed: ${message}`);
    await vi.advanceTimersByTimeAsync(60000);
    expect(offerCount(setup)).toBe(1);
  });

  it("retries on demand after a failure", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    setup.relayHarness.latest().receive(`h:${setup.host.record.host_id}`, {
      t: "connect_fail",
      reason: "busy",
    });
    await settle(10);
    expect(lastState(setup)).toBe("failed: Too many devices connected");
    setup.manager.retryNow();
    expect(lastState(setup)).toBe("connecting");
    await waitForOffers(setup, 2);
  });

  it("stop cancels a pending retry", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
    setup.manager.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(offerCount(setup)).toBe(1);
  });

  it("gives up a stalled handshake after the attempt timeout", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    // The answer never arrives and nothing closes: the attempt deadline
    // re-enters backoff instead of parking forever.
    await vi.advanceTimersByTimeAsync(25000);
    expect(lastState(setup)).toBe("retrying in 1s");
    await vi.advanceTimersByTimeAsync(1000);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("leaves an open session alone when the relay socket closes", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    expect(lastState(setup)).toBe("connected");
    const statesBefore = setup.states.length;
    // Signaling dies while the direct channel is healthy: the session
    // stays up and the relay reopens quietly underneath.
    setup.relayHarness.latest().close();
    await settle(10);
    expect(lastState(setup)).toBe("connected");
    expect(setup.states).toHaveLength(statesBefore);
    expect(offerCount(setup)).toBe(1);
    expect(setup.manager.send("ping")).toBe(true);
  });

  it("reopens the relay socket in the background with backoff", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    const statesBefore = setup.states.length;
    setup.relayHarness.latest().close();
    await settle(10);
    // The first reopen starts at once, not after a delay.
    expect(setup.relayHarness.sockets).toHaveLength(2);
    // Each failure schedules the next retry: 1s, then 2s, then 4s.
    setup.relayHarness.latest().fail();
    await settle(10);
    expect(setup.relayHarness.sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(setup.relayHarness.sockets).toHaveLength(3);
    setup.relayHarness.latest().fail();
    await settle(10);
    await vi.advanceTimersByTimeAsync(2000);
    expect(setup.relayHarness.sockets).toHaveLength(4);
    // A failed reopen shows nothing and the session stays open.
    expect(setup.states).toHaveLength(statesBefore);
    expect(lastState(setup)).toBe("connected");
    expect(setup.manager.send("ping")).toBe(true);
  });

  it("starts no second reopen while one is already running", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    setup.relayHarness.latest().close();
    await settle(5);
    expect(setup.relayHarness.sockets).toHaveLength(2);
    setup.relayHarness.latest().close();
    await settle(10);
    expect(setup.relayHarness.sockets).toHaveLength(2);
    // One chain, not two: a single retry follows.
    await vi.advanceTimersByTimeAsync(1000);
    expect(setup.relayHarness.sockets).toHaveLength(3);
    expect(lastState(setup)).toBe("connected");
  });

  it("still enters backoff when the relay socket closes mid-handshake", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    // No direct channel yet: answers could never arrive, so back off.
    setup.relayHarness.latest().close();
    await settle(10);
    expect(lastState(setup)).toBe("retrying in 1s");
    await vi.advanceTimersByTimeAsync(1000);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("attempts again over the reopened relay when the direct channel later drops", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    setup.relayHarness.latest().close();
    await settle(10);
    setup.relayHarness.latest().open();
    await settle(10);
    expect(lastState(setup)).toBe("connected");
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastState(setup)).toBe("connecting");
    await waitForOffers(setup, 2);
  });

  it("recycles an open session hidden past the recycle threshold", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    expect(lastState(setup)).toBe("connected");
    setup.visibility.setVisible(false);
    await vi.advanceTimersByTimeAsync(30000);
    setup.visibility.setVisible(true);
    // No 1s wait: the fresh attempt starts at once on a new socket.
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    expect(setup.relayHarness.sockets[0]?.readyState).toBe(3);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("recycles a waiting session hidden past the recycle threshold", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
    setup.visibility.setVisible(false);
    await vi.advanceTimersByTimeAsync(30000);
    setup.visibility.setVisible(true);
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
    // The backoff was reset: the next failure retries in 1s, not 2s.
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
  });

  it("recycles a handshake hidden past the recycle threshold", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    setup.visibility.setVisible(false);
    await vi.advanceTimersByTimeAsync(30000);
    setup.visibility.setVisible(true);
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("restarts at once on online while open", async () => {
    const net = createNetworkHarness();
    const setup = await createManager(undefined, net.network);
    await startAndOffer(setup);
    await completeHandshake(setup);
    expect(lastState(setup)).toBe("connected");
    net.goOnline();
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    expect(setup.relayHarness.sockets[0]?.readyState).toBe(3);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
    // The backoff was reset: the next failure retries in 1s.
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
  });

  it("restarts at once on online while waiting", async () => {
    const net = createNetworkHarness();
    const setup = await createManager(undefined, net.network);
    await startAndOffer(setup);
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
    net.goOnline();
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("restarts at once on online while attempting", async () => {
    const net = createNetworkHarness();
    const setup = await createManager(undefined, net.network);
    await startAndOffer(setup);
    net.goOnline();
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("ignores online while hidden", async () => {
    const net = createNetworkHarness();
    const setup = await createManager(undefined, net.network);
    await startAndOffer(setup);
    await dropChannel(setup);
    setup.visibility.setVisible(false);
    net.goOnline();
    await settle(5);
    expect(lastState(setup)).toBe("retrying in 1s");
    expect(setup.relayHarness.sockets).toHaveLength(1);
    expect(offerCount(setup)).toBe(1);
  });

  it("ignores online while failed", async () => {
    const net = createNetworkHarness();
    const setup = await createManager(undefined, net.network);
    await startAndOffer(setup);
    setup.relayHarness.latest().receive(`h:${setup.host.record.host_id}`, {
      t: "connect_fail",
      reason: "busy",
    });
    await settle(10);
    expect(lastState(setup)).toBe("failed: Too many devices connected");
    net.goOnline();
    await settle(5);
    expect(lastState(setup)).toBe("failed: Too many devices connected");
    expect(setup.relayHarness.sockets).toHaveLength(1);
    expect(offerCount(setup)).toBe(1);
  });

  it("ignores a late close from a replaced relay socket", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await completeHandshake(setup);
    expect(lastState(setup)).toBe("connected");
    // Defer the old socket's close event like a real browser would, then
    // recycle past the threshold and deliver the stale close late.
    const old = setup.relayHarness.latest();
    const oldOnclose = old.onclose;
    old.close = () => {
      old.readyState = 3;
    };
    setup.visibility.setVisible(false);
    await vi.advanceTimersByTimeAsync(30000);
    setup.visibility.setVisible(true);
    expect(lastState(setup)).toBe("connecting");
    oldOnclose?.(new CloseEvent("close", { code: 1006 }));
    await settle(5);
    expect(lastState(setup)).toBe("connecting");
    expect(setup.relayHarness.sockets).toHaveLength(2);
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 2);
  });

  it("ignores a stale relay failure after recycling", async () => {
    const net = createNetworkHarness();
    const setup = await createManager(undefined, net.network);
    setup.manager.start();
    await settle(5);
    expect(lastState(setup)).toBe("connecting");
    net.goOnline();
    expect(setup.relayHarness.sockets).toHaveLength(2);
    // The old socket fails late, after the fresh attempt began.
    setup.relayHarness.sockets[0]?.fail();
    await settle(5);
    expect(lastState(setup)).toBe("connecting");
    setup.relayHarness.latest().open();
    await waitForOffers(setup, 1);
  });

  it("reuses TURN credentials across drop and retry", async () => {
    let calls = 0;
    const fetchTurn: TurnFetcher = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          iceServers: [{ urls: "turn:turn.example:3478" }],
          ttl: 14400,
        }),
      };
    };
    const setup = await createManager(fetchTurn);
    await startAndOffer(setup);
    expect(calls).toBe(1);
    await dropChannel(setup);
    await vi.advanceTimersByTimeAsync(1000);
    await waitForOffers(setup, 2);
    expect(calls).toBe(1);
  });

  it("refetches TURN credentials in a new manager after stop", async () => {
    let calls = 0;
    const fetchTurn: TurnFetcher = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          iceServers: [{ urls: "turn:turn.example:3478" }],
          ttl: 14400,
        }),
      };
    };
    const first = await createManager(fetchTurn);
    await startAndOffer(first);
    expect(calls).toBe(1);
    first.manager.stop();
    const next = new ConnectionManager({
      relay: first.relayHarness.relay,
      host: first.host.record,
      device: first.device,
      fetchTurn,
      createConnection: first.peerHarness.factory,
      visibility: first.visibility.visibility,
    });
    active = { ...first, manager: next };
    next.start();
    await settle(5);
    await waitForOffers(active, 2);
    expect(calls).toBe(2);
  });

  async function answerLatestWithoutPairing(setup: ManagerSetup): Promise<void> {
    const offers = setup.relayHarness.sockets
      .flatMap((socket) => socket.envelopes())
      .filter((e) => e.body.t === "offer");
    const last = offers[offers.length - 1];
    if (!last) {
      throw new Error("no offer to answer");
    }
    const sig = await signTestAnswer(
      setup.host.privateKey,
      setup.device.deviceId,
      (last.body as unknown as { sig: string }).sig,
      ANSWER_SDP,
    );
    const before = setup.peerHarness.latest().remoteDescriptions.length;
    setup.relayHarness.latest().receive(`h:${setup.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig,
    });
    const deadline = realDateNow() + WAIT_MS;
    while (setup.peerHarness.latest().remoteDescriptions.length <= before) {
      if (realDateNow() > deadline) {
        throw new Error("remote description was never set");
      }
      await pump();
    }
  }

  async function exhaustTwoRestarts(setup: ManagerSetup, baseOffers: number): Promise<void> {
    await answerLatestWithoutPairing(setup);
    await vi.advanceTimersByTimeAsync(ICE_RESTART_DELAY_MS);
    await waitForOffers(setup, baseOffers + 1);
    await answerLatestWithoutPairing(setup);
    await vi.advanceTimersByTimeAsync(ICE_RESTART_DELAY_MS);
    await waitForOffers(setup, baseOffers + 2);
    await answerLatestWithoutPairing(setup);
    await vi.advanceTimersByTimeAsync(ICE_RESTART_DELAY_MS);
    await settle(10);
  }

  it("after two ICE restarts exhaust, makes new attempts with growing waits, reuses TURN, and resets on success", async () => {
    let turnCalls = 0;
    const fetchTurn: TurnFetcher = async () => {
      turnCalls += 1;
      return {
        ok: true,
        json: async () => ({
          iceServers: [{ urls: "turn:turn.example:3478" }],
          ttl: 14400,
        }),
      };
    };
    const setup = await createManager(fetchTurn);
    await startAndOffer(setup);
    expect(turnCalls).toBe(1);

    const delays = RESTART_EXHAUSTED_BACKOFF_SECONDS;
    let totalOffers = 1;
    for (let i = 0; i < 3; i += 1) {
      await exhaustTwoRestarts(setup, totalOffers);
      totalOffers += 2;
      const peer = setup.peerHarness.peers[i];
      expect(peer?.offerCalls).toEqual([undefined, { iceRestart: true }, { iceRestart: true }]);
      expect(lastState(setup)).toBe(`retrying in ${delays[i]}s`);
      await vi.advanceTimersByTimeAsync((delays[i] ?? 60) * 1000);
      expect(lastState(setup)).toBe("connecting");
      totalOffers += 1;
      await waitForOffers(setup, totalOffers);
      // New attempt uses a fresh RTCPeerConnection (not an ICE restart) and reuses TURN.
      expect(setup.peerHarness.peers).toHaveLength(i + 2);
      expect(setup.peerHarness.latest().offerCalls).toEqual([undefined]);
      expect(turnCalls).toBe(1);
    }

    // Backoff resets on success.
    await completeHandshake(setup);
    expect(lastState(setup)).toBe("connected");
    await dropChannel(setup);
    expect(lastState(setup)).toBe("retrying in 1s");
  });

  it("stops retrying after restarts exhaust when hidden and resumes when visible", async () => {
    const setup = await createManager();
    await startAndOffer(setup);
    await exhaustTwoRestarts(setup, 1);
    expect(lastState(setup)).toBe("retrying in 2s");
    setup.visibility.setVisible(false);
    await vi.advanceTimersByTimeAsync(20000);
    expect(setup.peerHarness.peers).toHaveLength(1);
    setup.visibility.setVisible(true);
    expect(lastState(setup)).toBe("connecting");
    await waitForOffers(setup, 4);
    expect(setup.peerHarness.peers).toHaveLength(2);
  });

  it("shows the TURN cap message and stops retrying when restarts exhaust under a daily cap", async () => {
    const resetAt = Date.UTC(2026, 11, 23);
    const fetchTurn: TurnFetcher = async () => ({
      ok: false,
      json: async () => ({ error: "daily_limited", resetAt }),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const setup = await createManager(fetchTurn);
      await startAndOffer(setup);
      await exhaustTwoRestarts(setup, 1);
      expect(lastState(setup)).toContain("failed:");
      expect(lastState(setup)).toContain("the relay is full today");
      await vi.advanceTimersByTimeAsync(120000);
      expect(setup.peerHarness.peers).toHaveLength(1);
      expect(offerCount(setup)).toBe(3);
      // Returning to visible must not resume retrying once cap-failed.
      setup.visibility.setVisible(false);
      setup.visibility.setVisible(true);
      await settle(10);
      expect(setup.peerHarness.peers).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("documentVisibility", () => {
  it("wires the visibilitychange listener", () => {
    const visibility = documentVisibility();
    let calls = 0;
    const stop = visibility.onChange(() => {
      calls += 1;
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toBe(1);
    expect(visibility.isVisible()).toBe(document.visibilityState === "visible");
    stop();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toBe(1);
  });
});
