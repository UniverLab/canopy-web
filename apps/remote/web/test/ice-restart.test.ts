// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { b64decode, generateDeviceKey, importSpkiVerifyKey } from "../src/crypto.js";
import type { DeviceKey } from "../src/crypto.js";
import { ICE_RESTART_DELAY_MS, ICE_RESTART_MAX } from "../src/ice-restart.js";
import { HostPeer, clearTurnCache } from "../src/peer.js";
import type { PeerEvent } from "../src/peer.js";
import {
  connectRelay,
  createPeerHarness,
  createRelayHarness,
  createTestHost,
  createTurnFetcher,
  signTestAnswer,
} from "./fakes.js";
import type { FakeWebSocket, PeerHarness, RelayHarness, TestHost } from "./fakes.js";

const realSetImmediate = globalThis.setImmediate;
const realSetTimeout: typeof setTimeout = globalThis.setTimeout;
const ANSWER_SDP = "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n";

interface OfferBody {
  t: "offer";
  device_id: string;
  ts: string;
  sdp: string;
  sig: string;
}

interface RestartSetup {
  relayHarness: RelayHarness;
  ws: FakeWebSocket;
  peerHarness: PeerHarness;
  turnCalls: string[];
  device: DeviceKey;
  host: TestHost;
  events: PeerEvent[];
  peer: HostPeer;
}

async function flushAsync(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
  }
}

function offersOf(setup: RestartSetup): OfferBody[] {
  return setup.ws
    .envelopes()
    .filter((e) => e.to === `h:${setup.host.record.host_id}` && e.body.t === "offer")
    .map((e) => e.body as unknown as OfferBody);
}

async function waitForOffers(setup: RestartSetup, count: number): Promise<void> {
  // Poll on wall-clock time: the offer path runs real ECDSA crypto on the
  // threadpool, which can lag the event loop under full-suite load, so a
  // fixed number of event-loop turns is not enough.
  for (let i = 0; i < 150 && offersOf(setup).length < count; i += 1) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 10));
  }
  expect(offersOf(setup)).toHaveLength(count);
}

async function waitForRemoteDescriptions(setup: RestartSetup, count: number): Promise<void> {
  for (let i = 0; i < 150 && setup.peerHarness.latest().remoteDescriptions.length < count; i += 1) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 10));
  }
  expect(setup.peerHarness.latest().remoteDescriptions).toHaveLength(count);
}

async function offerSignatureValid(
  device: DeviceKey,
  hostId: string,
  offer: OfferBody,
): Promise<boolean> {
  const key = await importSpkiVerifyKey(device.spki);
  return globalThis.crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new Uint8Array(b64decode(offer.sig)),
    new TextEncoder().encode(`canopy-remote/v1/offer\n${hostId}\n${offer.ts}\n${offer.sdp}`),
  );
}

async function sendValidAnswer(setup: RestartSetup, offer: OfferBody, sdp: string): Promise<void> {
  const sig = await signTestAnswer(
    setup.host.privateKey,
    setup.device.deviceId,
    offer.sig,
    sdp,
  );
  setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp, sig });
}

async function setupAndAnswerInitial(): Promise<{ setup: RestartSetup; pending: Promise<void> }> {
  const relayHarness = createRelayHarness();
  const ws = await connectRelay(relayHarness);
  const peerHarness = createPeerHarness();
  const turn = createTurnFetcher(true);
  const device = await generateDeviceKey();
  const host = await createTestHost();
  const events: PeerEvent[] = [];
  const peer = new HostPeer({
    relay: relayHarness.relay,
    host: host.record,
    device,
    fetchTurn: turn.fetchTurn,
    createConnection: peerHarness.factory,
    nowMs: () => 1793100000_000,
  });
  peer.onEvent((ev) => events.push(ev));
  const setup: RestartSetup = {
    relayHarness,
    ws,
    peerHarness,
    turnCalls: turn.calls,
    device,
    host,
    events,
    peer,
  };
  const pending = peer.connect();
  await waitForOffers(setup, 1);
  const initial = offersOf(setup)[0];
  if (!initial) {
    throw new Error("missing initial offer");
  }
  await sendValidAnswer(setup, initial, `${ANSWER_SDP}a=mid:0\r\n`);
  await waitForRemoteDescriptions(setup, 1);
  return { setup, pending };
}

async function cleanupPending(setup: RestartSetup, pending: Promise<void>): Promise<void> {
  setup.peer.close();
  await pending.catch(() => {});
}

describe("HostPeer ICE restart", () => {
  beforeEach(() => {
    clearTurnCache();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports the configured delay and max restart count", () => {
    expect(ICE_RESTART_DELAY_MS).toBe(6000);
    expect(ICE_RESTART_MAX).toBe(2);
  });

  it("restarts at 6 s and 12 s on the same peer without fetching TURN, then stops at 18 s", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();

    await vi.advanceTimersByTimeAsync(5999);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await waitForOffers(setup, 2);
    const restart1 = offersOf(setup)[1];
    if (!restart1) {
      throw new Error("missing first restart offer");
    }
    expect(setup.peerHarness.peers).toHaveLength(1);
    expect(pc.offerCalls).toEqual([undefined, { iceRestart: true }]);
    await expect(
      offerSignatureValid(setup.device, setup.host.record.host_id, restart1),
    ).resolves.toBe(true);
    expect(setup.turnCalls).toHaveLength(1);
    expect(pc.closed).toBe(false);
    expect(setup.events.filter((ev) => ev.type === "failed" || ev.type === "ice")).toHaveLength(0);

    await sendValidAnswer(setup, restart1, `${ANSWER_SDP}a=mid:1\r\n`);
    await waitForRemoteDescriptions(setup, 2);

    await vi.advanceTimersByTimeAsync(5999);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1);
    await waitForOffers(setup, 3);
    const restart2 = offersOf(setup)[2];
    if (!restart2) {
      throw new Error("missing second restart offer");
    }
    expect(setup.peerHarness.peers).toHaveLength(1);
    expect(pc.offerCalls).toEqual([undefined, { iceRestart: true }, { iceRestart: true }]);
    await expect(
      offerSignatureValid(setup.device, setup.host.record.host_id, restart2),
    ).resolves.toBe(true);
    expect(setup.turnCalls).toHaveLength(1);

    await sendValidAnswer(setup, restart2, `${ANSWER_SDP}a=mid:2\r\n`);
    await waitForRemoteDescriptions(setup, 3);

    await vi.advanceTimersByTimeAsync(6000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(3);
    expect(pc.closed).toBe(false);
    expect(setup.events.filter((ev) => ev.type === "failed" || ev.type === "ice")).toHaveLength(0);
    expect(setup.turnCalls).toHaveLength(1);

    await cleanupPending(setup, pending);
  });

  it("does not restart if connectionState becomes connected at 3 s", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();

    await vi.advanceTimersByTimeAsync(3000);
    pc.setConnectionState("connected");

    await vi.advanceTimersByTimeAsync(15000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);
    expect(pc.offerCalls).toEqual([undefined]);

    await cleanupPending(setup, pending);
  });

  it("does not restart if iceConnectionState becomes connected at 3 s", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();

    await vi.advanceTimersByTimeAsync(3000);
    pc.setIceConnectionState("connected");

    await vi.advanceTimersByTimeAsync(15000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);
    expect(pc.offerCalls).toEqual([undefined]);

    await cleanupPending(setup, pending);
  });

  it("does not restart if the data channel opens at 3 s", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();

    await vi.advanceTimersByTimeAsync(3000);
    pc.firstChannel().remoteOpen();
    await pending;

    await vi.advanceTimersByTimeAsync(15000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);
    expect(pc.offerCalls).toEqual([undefined]);

    setup.peer.close();
  });

  it("keeps the attempt alive and stops restarting on connect_fail for a restart offer", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();

    await vi.advanceTimersByTimeAsync(6000);
    await waitForOffers(setup, 2);

    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "connect_fail", reason: "busy" });
    await flushAsync();
    expect(pc.closed).toBe(false);
    expect(setup.events.filter((ev) => ev.type === "failed")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(12000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(2);

    pc.firstChannel().remoteOpen();
    await pending;
    expect(setup.events).toContainEqual({ type: "open" });

    setup.peer.close();
  });

  it("keeps the attempt alive and stops restarting on a bad restart answer signature", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();

    await vi.advanceTimersByTimeAsync(6000);
    await waitForOffers(setup, 2);
    const restart1 = offersOf(setup)[1];
    if (!restart1) {
      throw new Error("missing restart offer");
    }
    const forged = `${restart1.sig.slice(0, -4)}MA==`;
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp: ANSWER_SDP, sig: forged });
    await flushAsync();
    expect(pc.closed).toBe(false);
    expect(pc.remoteDescriptions).toHaveLength(1);
    expect(setup.events.filter((ev) => ev.type === "failed")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(12000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(2);

    await cleanupPending(setup, pending);
  });

  it("keeps the attempt alive and stops restarting if setRemoteDescription throws for a restart answer", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();
    pc.setRemoteDescription = async () => {
      throw new Error("boom");
    };

    await vi.advanceTimersByTimeAsync(6000);
    await waitForOffers(setup, 2);
    const restart1 = offersOf(setup)[1];
    if (!restart1) {
      throw new Error("missing restart offer");
    }
    await sendValidAnswer(setup, restart1, `${ANSWER_SDP}a=mid:1\r\n`);
    await flushAsync();
    expect(pc.closed).toBe(false);
    expect(setup.events.filter((ev) => ev.type === "failed")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(12000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(2);

    await cleanupPending(setup, pending);
  });

  it("keeps the attempt alive and stops restarting if createOffer throws on restart", async () => {
    const { setup, pending } = await setupAndAnswerInitial();
    const pc = setup.peerHarness.latest();
    pc.createOffer = async () => {
      throw new Error("restart unsupported");
    };

    await vi.advanceTimersByTimeAsync(6000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);
    expect(pc.closed).toBe(false);
    expect(setup.events.filter((ev) => ev.type === "failed")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(12000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);

    await cleanupPending(setup, pending);
  });

  it("does not send a second restart when the first restart offer goes unanswered", async () => {
    const { setup, pending } = await setupAndAnswerInitial();

    await vi.advanceTimersByTimeAsync(6000);
    await waitForOffers(setup, 2);

    await vi.advanceTimersByTimeAsync(6000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(2);

    await cleanupPending(setup, pending);
  });

  it("clears the pending restart timer when closed before 6 s", async () => {
    const { setup, pending } = await setupAndAnswerInitial();

    await vi.advanceTimersByTimeAsync(3000);
    setup.peer.close();
    await pending.catch(() => {});

    await vi.advanceTimersByTimeAsync(15000);
    await flushAsync();
    expect(offersOf(setup)).toHaveLength(1);
    expect(setup.peerHarness.latest().offerCalls).toEqual([undefined]);
  });
});
