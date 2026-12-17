// SPDX-License-Identifier: Apache-2.0
// F-07: a guest offer with no usable answer must surface instead of
// hanging on the loading screen: silence for 20 s fails, an unparsable
// answer fails at once, Try again re-offers, and a valid answer stays
// quiet.
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateDeviceKey } from "../src/crypto.js";
import type { DeviceKey } from "../src/crypto.js";
import { GUEST_ANSWER_TIMEOUT_MS, GUEST_NO_ANSWER_MESSAGE, GuestPeer } from "../src/guest-peer.js";
import { createGuestView } from "../src/guest-views.js";
import { SessionStore } from "../src/sessions.js";
import type { PeerEvent } from "../src/peer.js";
import type { GuestHostRecord } from "../src/guest-store.js";
import { guestHostKey } from "../src/guest-store.js";
import {
  answerGuestOffer,
  connectRelay,
  createPeerHarness,
  createRelayHarness,
  createTestHost,
  createTurnFetcher,
} from "./fakes.js";
import type { PeerHarness, RelayHarness, TestHost } from "./fakes.js";

const ANSWER_SDP = "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n";
const OWNER_UID = 7;
const GUEST_LOGIN = "OctoCat";
const GUEST_UID = 1001;
const GUEST_SECRET = "K7Q3HM9P2XACDEFGHJKMNPQRST";

interface Setup {
  relayHarness: RelayHarness;
  ws: import("./fakes.js").FakeWebSocket;
  peerHarness: PeerHarness;
  device: DeviceKey;
  host: TestHost;
  events: PeerEvent[];
  pins: Map<string, GuestHostRecord>;
  peer: GuestPeer;
}

async function setupGuest(): Promise<Setup> {
  const relayHarness = createRelayHarness();
  const ws = await connectRelay(relayHarness);
  const peerHarness = createPeerHarness();
  const device = await generateDeviceKey();
  const host = await createTestHost();
  const events: PeerEvent[] = [];
  const pins = new Map<string, GuestHostRecord>();
  const peer = new GuestPeer({
    relay: relayHarness.relay,
    ownerUid: OWNER_UID,
    hostId: host.record.host_id,
    device,
    login: GUEST_LOGIN,
    uid: GUEST_UID,
    secret: GUEST_SECRET,
    fetchTurn: createTurnFetcher(true).fetchTurn,
    createConnection: peerHarness.factory,
    nowMs: () => 1793100000_000,
    getPin: async (ownerUid, hostId) => pins.get(guestHostKey(ownerUid, hostId)) ?? null,
    savePin: async (record) => {
      pins.set(record.key, record);
    },
  });
  peer.onEvent((ev) => events.push(ev));
  return { relayHarness, ws, peerHarness, device, host, events, pins, peer };
}

const offersOf = (setup: Setup): unknown[] =>
  setup.ws.envelopes().filter((e) => e.body.t === "offer");

// The handshake is crypto-bound async work, not timers: poll the
// observable condition without moving the fake clock, so the 20 s answer
// timer under test keeps its full budget. Advancing by 0 flushes the
// crypto microtasks; flush() itself is unusable here because it relies
// on a real setTimeout, which is frozen under fake timers.
async function waitForOffer(setup: Setup): Promise<void> {
  for (let i = 0; i < 500 && offersOf(setup).length === 0; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(offersOf(setup)).not.toHaveLength(0);
}

async function waitForOffers(setup: Setup, count: number): Promise<void> {
  for (let i = 0; i < 500 && offersOf(setup).length < count; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(offersOf(setup)).toHaveLength(count);
}

async function waitForRemoteDescription(setup: Setup): Promise<void> {
  for (let i = 0; i < 500 && !setup.peerHarness.latest().remoteDescription; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(setup.peerHarness.latest().remoteDescription).not.toBeNull();
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("guest answer timeout (F-07)", () => {
  it("fails with the no-answer message after 20 s of silence", async () => {
    expect(GUEST_ANSWER_TIMEOUT_MS).toBe(20_000);
    vi.useFakeTimers();
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    // Attach before the clock moves: the timeout fires inside the advance.
    const assertion = expect(pending).rejects.toThrow(GUEST_NO_ANSWER_MESSAGE);
    await waitForOffer(setup);
    expect(setup.events).toEqual([]);
    await vi.advanceTimersByTimeAsync(GUEST_ANSWER_TIMEOUT_MS);
    await assertion;
    expect(setup.events).toEqual([{ type: "failed", reason: GUEST_NO_ANSWER_MESSAGE }]);
  });

  it("fails at once on an answer frame it cannot parse", async () => {
    vi.useFakeTimers();
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    const assertion = expect(pending).rejects.toThrow(GUEST_NO_ANSWER_MESSAGE);
    await waitForOffer(setup);
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp: ANSWER_SDP });
    for (let i = 0; i < 500 && !setup.events.some((ev) => ev.type === "failed"); i += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    await assertion;
    expect(setup.events).toEqual([{ type: "failed", reason: GUEST_NO_ANSWER_MESSAGE }]);
  });

  it("rejects an answer signed for another guest uid", async () => {
    vi.useFakeTimers();
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    const assertion = expect(pending).rejects.toThrow("Host identity check failed");
    await waitForOffer(setup);
    setup.ws.receive(
      `h:${setup.host.record.host_id}`,
      await answerGuestOffer(setup.host, GUEST_UID + 1, ANSWER_SDP),
    );
    for (let i = 0; i < 500 && !setup.events.some((ev) => ev.type === "failed"); i += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    await assertion;
    expect(setup.events).toEqual([{ type: "failed", reason: "Host identity check failed" }]);
  });

  it("a retry after the timeout sends a new offer", async () => {
    vi.useFakeTimers();
    const setup = await setupGuest();
    const first = setup.peer.connect();
    const firstFailed = expect(first).rejects.toThrow(GUEST_NO_ANSWER_MESSAGE);
    await waitForOffer(setup);
    await vi.advanceTimersByTimeAsync(GUEST_ANSWER_TIMEOUT_MS);
    await firstFailed;
    // Try again is a fresh peer over the same relay, like guest.ts does.
    const events: PeerEvent[] = [];
    const retry = new GuestPeer({
      relay: setup.relayHarness.relay,
      ownerUid: OWNER_UID,
      hostId: setup.host.record.host_id,
      device: setup.device,
      login: GUEST_LOGIN,
      uid: GUEST_UID,
      secret: GUEST_SECRET,
      fetchTurn: createTurnFetcher(true).fetchTurn,
      createConnection: setup.peerHarness.factory,
      nowMs: () => 1793100000_000,
    });
    retry.onEvent((ev) => events.push(ev));
    const pending = retry.connect();
    const retryClosed = expect(pending).rejects.toThrow("Connection closed");
    await waitForOffers(setup, 2);
    expect(events).toEqual([]);
    retry.close();
    await retryClosed;
  });

  it("a valid answer stops the clock: no error after 20 s", async () => {
    vi.useFakeTimers();
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForOffer(setup);
    setup.ws.receive(
      `h:${setup.host.record.host_id}`,
      await answerGuestOffer(setup.host, GUEST_UID, ANSWER_SDP),
    );
    await waitForRemoteDescription(setup);
    await vi.advanceTimersByTimeAsync(GUEST_ANSWER_TIMEOUT_MS);
    expect(setup.events).toEqual([]);
    setup.peerHarness.latest().firstChannel().remoteOpen();
    await pending;
    expect(setup.events).toEqual([{ type: "open" }]);
  });

  it("leaving the view stops the clock: close clears the timer", async () => {
    vi.useFakeTimers();
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForOffer(setup);
    setup.peer.close();
    await expect(pending).rejects.toThrow("Connection closed");
    await vi.advanceTimersByTimeAsync(GUEST_ANSWER_TIMEOUT_MS);
    expect(setup.events).toEqual([]);
  });
});

describe("guest no-answer view (F-07)", () => {
  it("shows the error with Try again, which restarts the offer", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    let retries = 0;
    const view = createGuestView(
      root,
      new SessionStore(),
      {
        onOpenSession: () => {},
        onLeaveSession: () => {},
        onRetry: () => {
          retries += 1;
        },
        onSignOut: () => {},
        onForgetDevice: () => {},
        onInput: () => {},
      },
    );
    // The guest page path on failure: connecting route, failed state.
    view.showConnecting();
    view.setConnectionState(`failed: ${GUEST_NO_ANSWER_MESSAGE}`);
    // Nothing stays on the bare loading screen: the banner carries the
    // message and the retry button restarts the offer without a reload.
    const banner = root.querySelector(".conn-banner");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain(GUEST_NO_ANSWER_MESSAGE);
    const retry = root.querySelector<HTMLButtonElement>("#guest-retry");
    expect(retry).not.toBeNull();
    expect(retry?.textContent).toBe("Try again");
    retry?.click();
    expect(retries).toBe(1);
  });
});
