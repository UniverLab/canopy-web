// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { b64decode, generateDeviceKey, importSpkiVerifyKey } from "../src/crypto.js";
import type { DeviceKey } from "../src/crypto.js";
import {
  FALLBACK_STUN_ICE_SERVERS,
  HostPeer,
  TURN_FETCH_TIMEOUT_MS,
  asIceCandidate,
  clearTurnCache,
  loadIceServers,
} from "../src/peer.js";
import type { PeerEvent } from "../src/peer.js";
import {
  connectRelay,
  createPeerHarness,
  createRelayHarness,
  createTestHost,
  createTurnFetcher,
  flush,
  signTestAnswer,
  waitForSend,
} from "./fakes.js";
import type { FakeWebSocket, PeerHarness, RelayHarness, TestHost } from "./fakes.js";

const ANSWER_SDP = "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n";

interface PeerSetup {
  relayHarness: RelayHarness;
  ws: FakeWebSocket;
  peerHarness: PeerHarness;
  turnCalls: string[];
  device: DeviceKey;
  host: TestHost;
  events: PeerEvent[];
  peer: HostPeer;
}

async function setupPeer(turnOk = true): Promise<PeerSetup> {
  const relayHarness = createRelayHarness();
  const ws = await connectRelay(relayHarness);
  const peerHarness = createPeerHarness();
  const turn = createTurnFetcher(turnOk);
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
  return { relayHarness, ws, peerHarness, turnCalls: turn.calls, device, host, events, peer };
}

function offerBody(setup: PeerSetup): { device_id: string; ts: string; sdp: string; sig: string } {
  const offer = setup.ws.envelopes().find((e) => e.body.t === "offer");
  if (!offer || offer.to !== `h:${setup.host.record.host_id}`) {
    throw new Error("no offer sent to the host");
  }
  return offer.body as unknown as { device_id: string; ts: string; sdp: string; sig: string };
}

async function waitForRemoteDescription(setup: PeerSetup): Promise<void> {
  for (let i = 0; i < 100 && !setup.peerHarness.latest().remoteDescription; i += 1) {
    await flush();
  }
  if (!setup.peerHarness.latest().remoteDescription) {
    throw new Error("remote description was never set");
  }
}

async function answerHandshake(setup: PeerSetup, sdp: string = ANSWER_SDP): Promise<void> {
  const offer = offerBody(setup);
  const sig = await signTestAnswer(
    setup.host.privateKey,
    setup.device.deviceId,
    offer.sig,
    sdp,
  );
  setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp, sig });
  await waitForRemoteDescription(setup);
}

async function setupAndOpen(): Promise<PeerSetup> {
  const setup = await setupPeer();
  const pending = setup.peer.connect();
  await waitForSend(setup.ws);
  await answerHandshake(setup);
  setup.peerHarness.latest().firstChannel().remoteOpen();
  await pending;
  return setup;
}

async function offerSignatureValid(
  device: DeviceKey,
  hostId: string,
  ts: string,
  sdp: string,
  sig: string,
): Promise<boolean> {
  const key = await importSpkiVerifyKey(device.spki);
  return globalThis.crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new Uint8Array(b64decode(sig)),
    new TextEncoder().encode(`canopy-remote/v1/offer\n${hostId}\n${ts}\n${sdp}`),
  );
}

describe("HostPeer", () => {
  it("sends a signed offer and opens the channel on a valid answer", async () => {
    const setup = await setupPeer();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);

    const offer = offerBody(setup);
    expect(offer.device_id).toBe(setup.device.deviceId);
    expect(offer.ts).toBe("1793100000");
    expect(offer.sdp).toBe(setup.peerHarness.latest().offerSdp);
    await expect(
      offerSignatureValid(setup.device, setup.host.record.host_id, offer.ts, offer.sdp, offer.sig),
    ).resolves.toBe(true);

    const pc = setup.peerHarness.latest();
    expect(pc.config.iceServers).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
    expect(pc.firstChannel().label).toBe("canopy-session-v1");
    expect(pc.firstChannel().ordered).toBe(true);

    // ICE before the answer is queued, not dropped.
    setup.ws.receive(`h:${setup.host.record.host_id}`, {
      t: "ice",
      candidate: { candidate: "c1", sdpMid: "0", sdpMLineIndex: 0 },
    });
    await flush();
    expect(pc.addedCandidates).toHaveLength(0);

    // An answer from another sender is ignored.
    setup.ws.receive("h:other", { t: "answer", sdp: ANSWER_SDP, sig: "bogus" });
    await flush();
    expect(pc.remoteDescription).toBeNull();

    await answerHandshake(setup);
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: ANSWER_SDP });
    expect(pc.addedCandidates).toEqual([
      { candidate: "c1", sdpMid: "0", sdpMLineIndex: 0 },
    ]);

    pc.firstChannel().remoteOpen();
    await pending;
    expect(setup.events).toContainEqual({ type: "open" });

    pc.firstChannel().deliver(`{"t":"out"}`);
    expect(setup.events).toContainEqual({ type: "message", data: `{"t":"out"}` });
  });

  it("refuses a forged answer and closes", async () => {
    const setup = await setupPeer();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    const offer = offerBody(setup);
    const forged = `${offer.sig.slice(0, -4)}MA==`;
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp: ANSWER_SDP, sig: forged });
    await expect(pending).rejects.toThrow("Host identity check failed");
    expect(setup.events).toContainEqual({ type: "failed", reason: "Host identity check failed" });
    expect(setup.peerHarness.latest().closed).toBe(true);
  });

  it.each([
    ["unknown_device", "This browser is no longer paired"],
    ["stale", "Clock skew: check this device's time"],
    ["busy", "Too many devices connected"],
    ["forbidden", "This host is not shared with you"],
  ])("fails with connect_fail %s", async (reason, message) => {
    const setup = await setupPeer();
    const pending = setup.peer.connect();
    const assertion = expect(pending).rejects.toThrow(message);
    await waitForSend(setup.ws);
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "connect_fail", reason });
    await assertion;
    expect(setup.events).toContainEqual({ type: "failed", reason: message });
  });

  it("trickles local candidates", async () => {
    const setup = await setupPeer();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    setup.peerHarness.latest().emitIceCandidate({ candidate: "c2", sdpMid: "0", sdpMLineIndex: 0 });
    const ice = setup.ws.envelopes().find((e) => e.body.t === "ice");
    expect(ice?.to).toBe(`h:${setup.host.record.host_id}`);
    expect(ice?.body).toEqual({
      t: "ice",
      candidate: { candidate: "c2", sdpMid: "0", sdpMLineIndex: 0 },
    });
    setup.peer.close();
    await expect(pending).rejects.toThrow("Connection closed");
  });

  it("sends bye and closes on close", async () => {
    const setup = await setupAndOpen();
    setup.peer.close();
    const byes = setup.ws.envelopes().filter((e) => e.body.t === "bye");
    expect(byes).toHaveLength(1);
    expect(byes[0]?.to).toBe(`h:${setup.host.record.host_id}`);
    expect(setup.peerHarness.latest().closed).toBe(true);
  });

  it("emits closed when the channel drops", async () => {
    const setup = await setupAndOpen();
    setup.peerHarness.latest().firstChannel().close();
    expect(setup.events).toContainEqual({ type: "closed" });
  });

  it("turn_failure_falls_back_to_stun", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const setup = await setupPeer(false);
      const pending = setup.peer.connect();
      await waitForSend(setup.ws);
      // Exactly one /turn attempt, then the backup STUN list: no retry, no throw.
      expect(setup.turnCalls).toEqual(["/turn"]);
      expect(setup.peerHarness.latest().config.iceServers).toEqual(FALLBACK_STUN_ICE_SERVERS);
      expect(FALLBACK_STUN_ICE_SERVERS).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("/turn"));
      await answerHandshake(setup);
      setup.peerHarness.latest().firstChannel().remoteOpen();
      await pending;
      expect(setup.events).toContainEqual({ type: "open" });
      expect(setup.events.filter((ev) => ev.type === "failed")).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it("falls back to STUN when the /turn fetch rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const servers = await loadIceServers(() => Promise.reject(new Error("boom")));
      expect(servers).toEqual(FALLBACK_STUN_ICE_SERVERS);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("/turn"));
    } finally {
      warn.mockRestore();
    }
  });

  it("falls back to STUN when the /turn fetch hangs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const hanging = () => new Promise<{ ok: boolean; json: () => Promise<unknown> }>(() => {});
      const pending = loadIceServers(hanging);
      await vi.advanceTimersByTimeAsync(TURN_FETCH_TIMEOUT_MS);
      expect(await pending).toEqual(FALLBACK_STUN_ICE_SERVERS);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("/turn"));
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it("falls back to STUN on a malformed /turn body", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const servers = await loadIceServers(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ nope: 1 }) }),
      );
      expect(servers).toEqual(FALLBACK_STUN_ICE_SERVERS);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("/turn"));
    } finally {
      warn.mockRestore();
    }
  });

  it("falls back to STUN when /turn returns no ICE servers", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const servers = await loadIceServers(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ iceServers: [] }) }),
      );
      expect(servers).toEqual(FALLBACK_STUN_ICE_SERVERS);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("/turn"));
    } finally {
      warn.mockRestore();
    }
  });

  it("ignores a second answer after the handshake completed", async () => {
    const setup = await setupAndOpen();
    const offer = offerBody(setup);
    const forged = `${offer.sig.slice(0, -4)}MA==`;
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp: ANSWER_SDP, sig: forged });
    await flush();
    await flush();
    expect(setup.events).not.toContainEqual({ type: "failed", reason: "Host identity check failed" });
    expect(setup.peerHarness.latest().closed).toBe(false);
  });
});

describe("loadIceServers TURN cache", () => {
  const SERVERS = [{ urls: "turn:turn.example:3478" }];
  const TTL_S = 14400;

  let now: number;
  let calls: string[];
  const key = (name: string): { cacheKey: string; nowMs: () => number } => ({
    cacheKey: name,
    nowMs: () => now,
  });

  beforeEach(() => {
    clearTurnCache();
    now = 1_000_000;
    calls = [];
  });

  function ttlFetcher(ttl: unknown): (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }> {
    return async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => ({ iceServers: [...SERVERS], ttl }) };
    };
  }

  it("reuses credentials while at least half the lifetime remains", async () => {
    const fetchTurn = ttlFetcher(TTL_S);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    now += (TTL_S * 1000) / 2;
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn"]);
  });

  it("refetches once less than half the lifetime remains", async () => {
    const fetchTurn = ttlFetcher(TTL_S);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    now += (TTL_S * 1000) / 2 + 1;
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn", "/turn"]);
  });

  it("keeps one account/host key from serving another", async () => {
    const fetchTurn = ttlFetcher(TTL_S);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(await loadIceServers(fetchTurn, key("b"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn", "/turn"]);
  });

  it("discards credentials on clearTurnCache", async () => {
    const fetchTurn = ttlFetcher(TTL_S);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    clearTurnCache();
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn", "/turn"]);
  });

  it("does not cache answers that state no lifetime", async () => {
    const fetchTurn = ttlFetcher(undefined);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn", "/turn"]);
  });

  it("skips caching when clearTurnCache runs during an in-flight /turn fetch", async () => {
    const deferred: {
      resolve: (value: { ok: boolean; json: () => Promise<unknown> }) => void;
    } = { resolve: () => {} };
    const fetchTurn = (url: string) => {
      calls.push(url);
      return new Promise<{ ok: boolean; json: () => Promise<unknown> }>((resolve) => {
        deferred.resolve = resolve;
      });
    };
    const pending = loadIceServers(fetchTurn, key("a"));
    clearTurnCache();
    deferred.resolve({ ok: true, json: async () => ({ iceServers: SERVERS, ttl: TTL_S }) });
    expect(await pending).toEqual(SERVERS);
    const second = loadIceServers(ttlFetcher(TTL_S), key("a"));
    expect(await second).toEqual(SERVERS);
    expect(calls).toEqual(["/turn", "/turn"]);
  });

  it("refetches when the clock rolls back before the fetch timestamp", async () => {
    const fetchTurn = ttlFetcher(TTL_S);
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    now -= 1;
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn", "/turn"]);
  });

  it("keeps cached servers intact when the caller mutates the returned array", async () => {
    const fetchTurn = ttlFetcher(TTL_S);
    const first = await loadIceServers(fetchTurn, key("a"));
    first.push({ urls: "turn:mutated.example:3478" });
    expect(await loadIceServers(fetchTurn, key("a"))).toEqual(SERVERS);
    expect(calls).toEqual(["/turn"]);
  });
});

describe("asIceCandidate contract vectors", () => {
  const line = "candidate:1 1 UDP 1694498815 127.0.0.1 5000 typ host";

  it("V1 object full", () => {
    expect(
      asIceCandidate({ t: "ice", candidate: { candidate: line, sdpMid: "0", sdpMLineIndex: 0 } }),
    ).toEqual({ candidate: line, sdpMid: "0", sdpMLineIndex: 0 });
  });

  it("V2 object minimal", () => {
    expect(asIceCandidate({ t: "ice", candidate: { candidate: line } })).toEqual({
      candidate: line,
      sdpMid: null,
      sdpMLineIndex: null,
    });
  });

  it("V3 bare string", () => {
    expect(asIceCandidate({ t: "ice", candidate: line })).toEqual({
      candidate: line,
      sdpMid: null,
      sdpMLineIndex: null,
    });
  });

  it("V4 missing candidate", () => {
    expect(asIceCandidate({ t: "ice" })).toBeNull();
  });

  it("V5 candidate null", () => {
    expect(asIceCandidate({ t: "ice", candidate: null })).toBeNull();
  });

  it("delivers a host-shaped string candidate to addIceCandidate", async () => {
    const setup = await setupAndOpen();
    const pc = setup.peerHarness.latest();
    const before = pc.addedCandidates.length;
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "ice", candidate: line });
    await flush();
    await flush();
    expect(pc.addedCandidates).toHaveLength(before + 1);
    expect(pc.addedCandidates[before]).toEqual({
      candidate: line,
      sdpMid: null,
      sdpMLineIndex: null,
    });
  });
});
