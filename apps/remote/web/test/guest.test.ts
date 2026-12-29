// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { b64decode, b64encode, generateDeviceKey, importSpkiVerifyKey } from "../src/crypto.js";
import type { DeviceKey } from "../src/crypto.js";
import { GuestPeer, createGuestSession, guestRelayUrl, mountGuest, parseGuestLink } from "../src/guest.js";
import { GUEST_NO_ANSWER_MESSAGE } from "../src/guest-peer.js";
import type { GuestMountDeps } from "../src/guest.js";
import { INVITE_FORMAT_ERROR, INVITE_REFUSED_MESSAGE, INVITE_SPENT_MESSAGE, NEW_INVITE_MESSAGE } from "../src/guest-invite.js";
import type { GuestHostRecord } from "../src/guest-store.js";
import { guestHostKey } from "../src/guest-store.js";
import { clearTurnCache, connectFailMessage, loadIceServers } from "../src/peer.js";
import type { PeerEvent, TurnFetcher } from "../src/peer.js";
import { RelaySocket, defaultRelayUrl } from "../src/relay.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";
import {
  answerGuestOffer,
  connectRelay,
  createPeerHarness,
  createRelayHarness,
  createTestHost,
  createTurnFetcher,
  FakeStorage,
  FakeWebSocket,
  flush,
  signTestAnswer,
  textOf,
  waitForSend,
} from "./fakes.js";
import type { PeerHarness, RelayHarness, TestHost } from "./fakes.js";

const ANSWER_SDP = "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n";
const OWNER_UID = 7;
const HOST_ID = "0123456789abcdef";
const GUEST_LOGIN = "OctoCat";
const GUEST_UID = 1001;
const GUEST_SECRET = "K7Q3HM9P2XACDEFGHJKMNPQRST";

describe("parseGuestLink", () => {
  it("parses a well-formed guest link", () => {
    expect(parseGuestLink(`/g/7/${HOST_ID}`)).toEqual({ ownerUid: 7, hostId: HOST_ID });
    expect(parseGuestLink(`/g/7/${HOST_ID}/`)).toEqual({ ownerUid: 7, hostId: HOST_ID });
    expect(parseGuestLink("/g/123456789012345/fedcba9876543210")).toEqual({
      ownerUid: 123456789012345,
      hostId: "fedcba9876543210",
    });
  });

  it("rejects malformed links", () => {
    const bad = [
      "",
      "/",
      "/pair",
      "/g/",
      "/g/7",
      "/g/7/",
      "/g/0/0123456789abcdef",
      "/g/abc/0123456789abcdef",
      "/g/7/0123456789abcde",
      "/g/7/0123456789abcdef0",
      "/g/7/0123456789ABCDEF",
      "/g/7/0123456789abcdef/extra",
      "/g/7/0123456789abcdef?x=1",
      "/G/7/0123456789abcdef",
    ];
    for (const pathname of bad) {
      expect(parseGuestLink(pathname), pathname).toBeNull();
    }
  });
});

describe("guestRelayUrl", () => {
  it("is the device door with the owner as guest_of and the invite code", () => {
    expect(guestRelayUrl(OWNER_UID, "CNR-7K3Q-HM9P-2XAB-CDEF")).toBe(
      `${defaultRelayUrl()}?guest_of=${OWNER_UID}&invite=CNR-7K3Q-HM9P-2XAB-CDEF`,
    );
  });

  it("encodes the code as one query value", () => {
    const url = new URL(guestRelayUrl(OWNER_UID, "a&b=c d#e"));
    expect(url.searchParams.get("guest_of")).toBe(String(OWNER_UID));
    expect(url.searchParams.get("invite")).toBe("a&b=c d#e");
    expect(url.hash).toBe("");
  });
});

interface GuestSetup {
  relayHarness: RelayHarness;
  ws: FakeWebSocket;
  peerHarness: PeerHarness;
  device: DeviceKey;
  host: TestHost;
  events: PeerEvent[];
  pins: Map<string, GuestHostRecord>;
  writes: { count: number };
  peer: GuestPeer;
}

async function setupGuest(): Promise<GuestSetup> {
  const relayHarness = createRelayHarness();
  const ws = await connectRelay(relayHarness);
  const peerHarness = createPeerHarness();
  const turn = createTurnFetcher(true);
  const device = await generateDeviceKey();
  const host = await createTestHost();
  const events: PeerEvent[] = [];
  const pins = new Map<string, GuestHostRecord>();
  const writes = { count: 0 };
  const peer = new GuestPeer({
    relay: relayHarness.relay,
    ownerUid: OWNER_UID,
    hostId: host.record.host_id,
    device,
    login: GUEST_LOGIN,
    uid: GUEST_UID,
    secret: GUEST_SECRET,
    fetchTurn: turn.fetchTurn,
    createConnection: peerHarness.factory,
    nowMs: () => 1793100000_000,
    getPin: async (ownerUid, hostId) => pins.get(guestHostKey(ownerUid, hostId)) ?? null,
    savePin: async (record) => {
      writes.count += 1;
      pins.set(record.key, record);
    },
  });
  peer.onEvent((ev) => events.push(ev));
  return {
    relayHarness,
    ws,
    peerHarness,
    device,
    host,
    events,
    pins,
    writes,
    peer,
  };
}

function guestOfferBody(setup: GuestSetup): {
  t: string;
  ts: string;
  sdp: string;
  pubkey: string;
  sig: string;
  bind?: string;
} {
  const offer = setup.ws.envelopes().find((e) => e.body.t === "offer");
  if (!offer || offer.to !== `h:${setup.host.record.host_id}`) {
    throw new Error("no offer sent to the host");
  }
  return offer.body as unknown as {
    t: string;
    ts: string;
    sdp: string;
    pubkey: string;
    sig: string;
    bind?: string;
  };
}

async function offerSignatureValid(
  device: DeviceKey,
  hostId: string,
  ts: string,
  sdp: string,
  sig: string,
): Promise<boolean> {
  const key = await importSpkiVerifyKey(device.spki);
  const text =
    `canopy-remote/v1/guest-offer\n${hostId}\n${GUEST_LOGIN.toLowerCase()}\n${GUEST_UID}\n${ts}\n${sdp}`;
  return globalThis.crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new Uint8Array(b64decode(sig)),
    new TextEncoder().encode(text),
  );
}

// The binding MAC checked without the module under test: a raw HMAC over
// the documented lines, keyed by the secret bytes.
async function bindMacValid(
  secret: string,
  hostId: string,
  ts: string,
  sdp: string,
  pubkey: string,
  bind: string,
): Promise<boolean> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const text = [
    "canopy-guest-bind-v1",
    hostId,
    GUEST_LOGIN.toLowerCase(),
    String(GUEST_UID),
    ts,
    sdp,
    pubkey,
  ].join("\n");
  return globalThis.crypto.subtle.verify(
    "HMAC",
    key,
    new Uint8Array(b64decode(bind)),
    new TextEncoder().encode(text),
  );
}

async function waitForRemoteDescription(setup: GuestSetup): Promise<void> {
  for (let i = 0; i < 100 && !setup.peerHarness.latest().remoteDescription; i += 1) {
    await flush();
  }
  if (!setup.peerHarness.latest().remoteDescription) {
    throw new Error("remote description was never set");
  }
}

async function answerGuestHandshake(setup: GuestSetup, sdp: string = ANSWER_SDP): Promise<void> {
  setup.ws.receive(
    `h:${setup.host.record.host_id}`,
    await answerGuestOffer(setup.host, GUEST_UID, sdp),
  );
  await waitForRemoteDescription(setup);
}

describe("GuestPeer", () => {
  it("fetches TURN credentials for the host owner's room", async () => {
    const setup = await setupGuest();
    const relayHarness = createRelayHarness();
    const ws = await connectRelay(relayHarness);
    const peerHarness = createPeerHarness();
    const turn = createTurnFetcher(true);
    const peer = new GuestPeer({
      relay: relayHarness.relay,
      ownerUid: OWNER_UID,
      hostId: setup.host.record.host_id,
      device: setup.device,
      login: GUEST_LOGIN,
      uid: GUEST_UID,
      secret: GUEST_SECRET,
      fetchTurn: turn.fetchTurn,
      createConnection: peerHarness.factory,
      nowMs: () => 1793100000_000,
    });
    const pending = peer.connect();
    await waitForSend(ws);
    expect(turn.calls).toEqual([`/turn?owner=${OWNER_UID}&device_id=${setup.device.deviceId}`]);
    peer.close();
    await expect(pending).rejects.toThrow("Connection closed");
  });

  it("sends the bound offer: pubkey, signature and binding MAC, no device id", async () => {
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    const offer = guestOfferBody(setup);
    expect(offer.t).toBe("offer");
    expect(offer.ts).toBe("1793100000");
    expect(offer.pubkey).toBe(setup.device.spkiB64);
    expect("device_id" in offer).toBe(false);
    expect("device_spki" in offer).toBe(false);
    await expect(
      offerSignatureValid(
        setup.device,
        setup.host.record.host_id,
        offer.ts,
        offer.sdp,
        offer.sig,
      ),
    ).resolves.toBe(true);
    expect(typeof offer.bind).toBe("string");
    await expect(
      bindMacValid(
        GUEST_SECRET,
        setup.host.record.host_id,
        offer.ts,
        offer.sdp,
        offer.pubkey,
        offer.bind as string,
      ),
    ).resolves.toBe(true);
    setup.peer.close();
    await expect(pending).rejects.toThrow("Connection closed");
  });

  it("sends a signed offer without bind when the secret is spent", async () => {
    const setup = await setupGuest();
    const relayHarness = createRelayHarness();
    const ws = await connectRelay(relayHarness);
    const peerHarness = createPeerHarness();
    const peer = new GuestPeer({
      relay: relayHarness.relay,
      ownerUid: OWNER_UID,
      hostId: setup.host.record.host_id,
      device: setup.device,
      login: GUEST_LOGIN,
      uid: GUEST_UID,
      secret: null,
      fetchTurn: createTurnFetcher(true).fetchTurn,
      createConnection: peerHarness.factory,
      nowMs: () => 1793100000_000,
    });
    const pending = peer.connect();
    await waitForSend(ws);
    const offer = ws.envelopes().find((e) => e.body.t === "offer")?.body as unknown as {
      pubkey: string;
      sig: string;
      ts: string;
      sdp: string;
      bind?: string;
    };
    expect(offer.pubkey).toBe(setup.device.spkiB64);
    expect("bind" in offer).toBe(false);
    await expect(
      offerSignatureValid(
        setup.device,
        setup.host.record.host_id,
        offer.ts,
        offer.sdp,
        offer.sig,
      ),
    ).resolves.toBe(true);
    peer.close();
    await expect(pending).rejects.toThrow("Connection closed");
  });

  it("reports a host that refuses the offer as bad_signature", async () => {
    const setup = await setupGuest();
    let refused = 0;
    const relayHarness = createRelayHarness();
    const ws = await connectRelay(relayHarness);
    const peerHarness = createPeerHarness();
    const events: PeerEvent[] = [];
    const peer = new GuestPeer({
      relay: relayHarness.relay,
      ownerUid: OWNER_UID,
      hostId: setup.host.record.host_id,
      device: setup.device,
      login: GUEST_LOGIN,
      uid: GUEST_UID,
      secret: GUEST_SECRET,
      fetchTurn: createTurnFetcher(true).fetchTurn,
      createConnection: peerHarness.factory,
      nowMs: () => 1793100000_000,
      onBadSignature: () => {
        refused += 1;
      },
    });
    peer.onEvent((ev) => events.push(ev));
    const pending = peer.connect();
    await waitForSend(ws);
    ws.receive(`h:${setup.host.record.host_id}`, { t: "connect_fail", reason: "bad_signature" });
    await expect(pending).rejects.toThrow("Connection failed (bad_signature)");
    expect(refused).toBe(1);
    expect(events).toEqual([{ type: "failed", reason: "Connection failed (bad_signature)" }]);
  });

  it("pins the host key on first use and opens the channel", async () => {
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    // An answer from another sender is ignored.
    setup.ws.receive("h:other", { t: "answer", sdp: ANSWER_SDP, sig: "bogus", host_spki: "bogus" });
    await flush();
    expect(setup.peerHarness.latest().remoteDescription).toBeNull();
    await answerGuestHandshake(setup);
    expect(setup.peerHarness.latest().remoteDescription).toEqual({ type: "answer", sdp: ANSWER_SDP });
    expect(setup.pins.get(guestHostKey(OWNER_UID, setup.host.record.host_id))).toEqual({
      key: guestHostKey(OWNER_UID, setup.host.record.host_id),
      owner_uid: OWNER_UID,
      host_id: setup.host.record.host_id,
      host_spki: setup.host.record.host_spki,
      label: "",
    });
    setup.peerHarness.latest().firstChannel().remoteOpen();
    await pending;
    expect(setup.events).toEqual([{ type: "open" }]);
    expect(setup.writes.count).toBe(1);
  });

  it("trusts a matching pin without writing it again", async () => {
    const setup = await setupGuest();
    let pending = setup.peer.connect();
    await waitForSend(setup.ws);
    await answerGuestHandshake(setup);
    setup.peerHarness.latest().firstChannel().remoteOpen();
    await pending;
    expect(setup.writes.count).toBe(1);

    // A second visit: the pin is read, the presented key matches, no write.
    const relayHarness = createRelayHarness();
    const ws = await connectRelay(relayHarness);
    const peerHarness = createPeerHarness();
    const events: PeerEvent[] = [];
    const peer = new GuestPeer({
      relay: relayHarness.relay,
      ownerUid: OWNER_UID,
      hostId: setup.host.record.host_id,
      device: setup.device,
      login: GUEST_LOGIN,
      uid: GUEST_UID,
      secret: GUEST_SECRET,
      fetchTurn: createTurnFetcher(true).fetchTurn,
      createConnection: peerHarness.factory,
      nowMs: () => 1793100000_000,
      getPin: async (ownerUid, hostId) => setup.pins.get(guestHostKey(ownerUid, hostId)) ?? null,
      savePin: async (record) => {
        setup.pins.set(record.key, record);
      },
    });
    peer.onEvent((ev) => events.push(ev));
    pending = peer.connect();
    await waitForSend(ws);
    const sig = await signTestAnswer(setup.host.privateKey, `guest-${GUEST_UID}`, "", ANSWER_SDP);
    ws.receive(`h:${setup.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig,
      host_spki: setup.host.record.host_spki,
    });
    for (let i = 0; i < 100 && !peerHarness.latest().remoteDescription; i += 1) {
      await flush();
    }
    expect(peerHarness.latest().remoteDescription).not.toBeNull();
    peerHarness.latest().firstChannel().remoteOpen();
    await pending;
    expect(events).toEqual([{ type: "open" }]);
    expect(setup.writes.count).toBe(1);
  });

  it("fails when the presented key disagrees with the pin", async () => {
    const setup = await setupGuest();
    // A stale pin row: the right host id, the wrong key.
    setup.pins.set(guestHostKey(OWNER_UID, setup.host.record.host_id), {
      key: guestHostKey(OWNER_UID, setup.host.record.host_id),
      owner_uid: OWNER_UID,
      host_id: setup.host.record.host_id,
      host_spki: setup.device.spkiB64,
      label: "",
    });
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    const offer = guestOfferBody(setup);
    const sig = await signTestAnswer(setup.host.privateKey, setup.device.deviceId, offer.sig, ANSWER_SDP);
    setup.ws.receive(`h:${setup.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig,
      host_spki: setup.host.record.host_spki,
    });
    await expect(pending).rejects.toThrow("Host identity check failed");
    expect(setup.events).toEqual([{ type: "failed", reason: "Host identity check failed" }]);
    expect(setup.peerHarness.latest().remoteDescription).toBeNull();
  });

  it("fails when the presented key hashes to another host id", async () => {
    const setup = await setupGuest();
    const other = await createTestHost("other host");
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    const offer = guestOfferBody(setup);
    const sig = await signTestAnswer(other.privateKey, setup.device.deviceId, offer.sig, ANSWER_SDP);
    setup.ws.receive(`h:${setup.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig,
      host_spki: other.record.host_spki,
    });
    await expect(pending).rejects.toThrow("Host identity check failed");
    expect(setup.events).toEqual([{ type: "failed", reason: "Host identity check failed" }]);
    expect(setup.pins.size).toBe(0);
  });

  it("fails when the answer signature is forged under another key", async () => {
    const setup = await setupGuest();
    const other = await createTestHost("other host");
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    // The right key presented, but the signature made by another host's:
    // verification fails and nothing is pinned.
    const offer = guestOfferBody(setup);
    const sig = await signTestAnswer(other.privateKey, setup.device.deviceId, offer.sig, ANSWER_SDP);
    setup.ws.receive(`h:${setup.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig,
      host_spki: setup.host.record.host_spki,
    });
    await expect(pending).rejects.toThrow("Host identity check failed");
    expect(setup.events).toEqual([{ type: "failed", reason: "Host identity check failed" }]);
    expect(setup.peerHarness.latest().remoteDescription).toBeNull();
    expect(setup.pins.size).toBe(0);
  });

  it("fails closed when the answer signature is not base64", async () => {
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    // "!!!" never decodes: the peer must fail, not hang in connecting.
    setup.ws.receive(`h:${setup.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig: "!!!",
      host_spki: setup.host.record.host_spki,
    });
    await expect(pending).rejects.toThrow("Host identity check failed");
    expect(setup.events).toEqual([{ type: "failed", reason: "Host identity check failed" }]);
    expect(setup.peerHarness.latest().remoteDescription).toBeNull();
    expect(setup.pins.size).toBe(0);
  });

  it("fails at once on an answer it cannot parse", async () => {
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "answer", sdp: ANSWER_SDP, sig: "bogus" });
    await expect(pending).rejects.toThrow(GUEST_NO_ANSWER_MESSAGE);
    expect(setup.events).toEqual([{ type: "failed", reason: GUEST_NO_ANSWER_MESSAGE }]);
    expect(setup.peerHarness.latest().remoteDescription).toBeNull();
  });

  it("fails closed when the hub reports no grant", async () => {
    const setup = await setupGuest();
    const pending = setup.peer.connect();
    await waitForSend(setup.ws);
    setup.ws.receive(`h:${setup.host.record.host_id}`, { t: "connect_fail", reason: "forbidden" });
    await expect(pending).rejects.toThrow(connectFailMessage("forbidden"));
    expect(setup.events).toEqual([{ type: "failed", reason: connectFailMessage("forbidden") }]);
    expect(connectFailMessage("forbidden")).toBe("This host is not shared with you");
    expect(setup.pins.size).toBe(0);
  });
});

class FakeGuestHandle implements TerminalHandle {
  written: Uint8Array[] = [];
  private inputListeners: ((text: string) => void)[] = [];

  write = (data: Uint8Array): void => {
    this.written.push(data);
  };
  clear = (): void => {};
  focus = (): void => {};
  blur = (): void => {};
  scrollToBottom = (): void => {};
  isAtBottom = (): boolean => true;
  onUserInput = (callback: (text: string) => void): (() => void) => {
    this.inputListeners.push(callback);
    return () => {};
  };
  onScroll = (): (() => void) => () => {};
  onReady = (callback: () => void): (() => void) => {
    callback();
    return () => {};
  };
  getSelection = (): string => "";
  onSelectionChange = (): (() => void) => () => {};
  bufferText = (): string => "";
  dispose = (): void => {};

  emitInput(text: string): void {
    for (const listener of this.inputListeners) {
      listener(text);
    }
  }
}

describe("createGuestSession", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function setupSession(): {
    root: HTMLElement;
    sent: string[];
    handles: FakeGuestHandle[];
    session: ReturnType<typeof createGuestSession>;
  } {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const sent: string[] = [];
    const handles: FakeGuestHandle[] = [];
    const factory: TerminalFactory = () => {
      const handle = new FakeGuestHandle();
      handles.push(handle);
      return handle;
    };
    const session = createGuestSession(root, {
      login: "guest-user",
      send: (data) => {
        sent.push(data);
        return true;
      },
      onRetry: () => {},
      onSignOut: () => {},
      onForgetDevice: () => {},
      terminalFactory: factory,
    });
    return { root, sent, handles, session };
  }

  const frames = (sent: string[]): unknown[] => sent.map((raw) => JSON.parse(raw));

  function joinSession(session: ReturnType<typeof createGuestSession>, id = "s1", name = "build"): void {
    session.view.showList();
    session.push(JSON.stringify({ t: "sessions", items: [{ id, name }] }));
    session.open(id);
    const full = b64encode(new TextEncoder().encode("hello"));
    session.push(JSON.stringify({ t: "snapshot", id, cols: 80, rows: 24, seq: 7, data: full }));
    session.push(JSON.stringify({ t: "snapshot_more", id, data: "", last: true }));
  }

  it("shows one connecting stage until the first session list arrives", () => {
    const { root, session } = setupSession();
    session.view.showList();
    expect(root.querySelector("#offline-hive.home-stage")).not.toBeNull();
    expect(root.querySelector("#guest-list")).toBeNull();
    expect(root.querySelector('#offline-hive [role="status"]')?.textContent).toBe("Connecting to the host…");
    session.push(JSON.stringify({ t: "sessions", items: [{ id: "s1", name: "build" }] }));
    expect(root.querySelector("#guest-list")).not.toBeNull();
    expect(root.querySelector("#offline-hive")).toBeNull();
  });

  it("lists the granted sessions and attaches on open", () => {
    const { root, sent, session } = setupSession();
    session.view.showList();
    session.push(
      JSON.stringify({ t: "sessions", items: [{ id: "s1", name: "build" }, { id: "s2", name: "docs" }] }),
    );
    expect(root.querySelectorAll("[data-session]").length).toBe(2);
    root.querySelector<HTMLButtonElement>('[data-session="s2"]')?.click();
    expect(root.querySelector(".session-title")?.textContent).toBe("docs");
    expect(frames(sent)).toEqual([{ t: "attach", id: "s2" }]);
  });

  it("lands a denied attach back on the list with the unauthorized notice", () => {
    const { root, sent, session } = setupSession();
    session.view.showList();
    session.push(JSON.stringify({ t: "sessions", items: [{ id: "s1", name: "build" }] }));
    session.open("s9");
    session.push(JSON.stringify({ t: "error", code: "forbidden", id: "s9" }));
    expect(root.querySelector(".sessions-head h2")?.textContent).toBe("Shared sessions");
    expect(root.querySelector("#guest-notice")?.textContent).toBe("That session is not shared with you.");
    expect(frames(sent)).toEqual([
      { t: "attach", id: "s9" },
      { t: "detach", id: "s9" },
    ]);
  });

  it("names the denied session from its stale row", () => {
    const { root, session } = setupSession();
    session.view.showList();
    session.push(JSON.stringify({ t: "sessions", items: [{ id: "s1", name: "build" }] }));
    session.open("s1");
    session.push(JSON.stringify({ t: "error", code: "forbidden", id: "s1" }));
    expect(root.querySelector("#guest-notice")?.textContent).toBe("“build” is not shared with you.");
  });

  it("drops a live session to watch-only on a forbidden input", () => {
    const { root, sent, handles, session } = setupSession();
    joinSession(session);
    const before = sent.length;
    session.push(JSON.stringify({ t: "error", code: "forbidden", id: "s1", message: "watch only" }));
    // Still on the session, but the key bar is gone and typing is dropped.
    expect(root.querySelector(".session-title")?.textContent).toBe("build");
    expect(root.querySelector<HTMLElement>("#keybar")?.hidden).toBe(true);
    handles[0]?.emitInput("ls");
    expect(sent).toHaveLength(before);
  });

  it("mounts the terminal on snapshot and streams output into it", () => {
    const { root, handles, session } = setupSession();
    joinSession(session);
    expect(handles.length).toBe(1);
    expect(root.querySelector("#term-pane .term-fit")).not.toBeNull();
    session.push(
      JSON.stringify({ t: "out", id: "s1", seq: 8, data: b64encode(new TextEncoder().encode("!")) }),
    );
    expect(textOf(handles[0]?.written ?? [])).toBe("hello!");
    // Stale output the snapshot already covers never duplicates.
    session.push(
      JSON.stringify({ t: "out", id: "s1", seq: 7, data: b64encode(new TextEncoder().encode("?")) }),
    );
    expect(textOf(handles[0]?.written ?? [])).toBe("hello!");
  });

  it("sends typed text and key-bar keys as input frames", () => {
    const { root, sent, handles, session } = setupSession();
    joinSession(session);
    handles[0]?.emitInput("ls");
    root.querySelector<HTMLButtonElement>('#keybar button[data-key="enter"]')?.click();
    const outbound = frames(sent);
    expect(outbound[1]).toEqual({
      t: "input",
      id: "s1",
      data: b64encode(new TextEncoder().encode("ls")),
    });
    expect(outbound[2]).toEqual({ t: "input", id: "s1", data: b64encode(new Uint8Array([0x0d])) });
  });

  it("offers the builder, but no sheets and no spawn in a granted session", () => {
    const { root, session } = setupSession();
    joinSession(session);
    expect(root.querySelector("#term-builder")).not.toBeNull();
    expect(root.querySelector("#session-files")).toBeNull();
    expect(root.querySelector("#session-new")).toBeNull();
    // The builder sheet stays closed, so the terminal is the only text input.
    expect(root.querySelector("textarea")).toBeNull();
  });

  it("announces the exit on the session badge", () => {
    const { root, session } = setupSession();
    joinSession(session);
    session.push(JSON.stringify({ t: "exited", id: "s1", code: 1 }));
    expect(root.querySelector("#guest-exit")?.textContent).toBe("Session exited (1)");
  });

  it("clears the collected terminal text on a fresh snapshot", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const collected: Uint8Array[] = [];
    const handles: FakeGuestHandle[] = [];
    const factory: TerminalFactory = () => {
      const handle = new FakeGuestHandle();
      handles.push(handle);
      return handle;
    };
    const session = createGuestSession(root, {
      login: "guest-user",
      send: () => true,
      onRetry: () => {},
      onSignOut: () => {},
      onForgetDevice: () => {},
      terminalFactory: factory,
      onTerminalBytes: (bytes) => {
        collected.push(bytes);
      },
      onTerminalClear: () => {
        collected.length = 0;
      },
    });
    joinSession(session);
    expect(textOf(collected)).toBe("hello");
    const full = b64encode(new TextEncoder().encode("fresh"));
    session.push(JSON.stringify({ t: "snapshot", id: "s1", cols: 80, rows: 24, seq: 9, data: full }));
    session.push(JSON.stringify({ t: "snapshot_more", id: "s1", data: "", last: true }));
    expect(textOf(collected)).toBe("fresh");
  });
});

describe("mountGuest", () => {
  const CODE = "CNR-7K3Q-HM9P-2XAB-CDEF";
  const SECRET = "K7Q3HM9P2XACDEFGHJKMNPQRST";
  const DOTTED = `${CODE}.${SECRET}`;
  const IDENTITY = { login: "bob", uid: 4242 };

  afterEach(() => {
    document.body.innerHTML = "";
  });

  interface Mounted {
    root: HTMLElement;
    sockets: FakeWebSocket[];
    storage: FakeStorage;
    replaced: (string | undefined)[];
    host: TestHost;
    device: DeviceKey;
    peerHarness: PeerHarness;
    done: Promise<void>;
  }

  async function mount(options: {
    hash?: string;
    stored?: string;
    login?: { login: string; uid: number } | null;
    online?: boolean;
    signOut?: () => Promise<void>;
    fetchTurn?: TurnFetcher;
  }): Promise<Mounted> {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const host = await createTestHost();
    const device = await generateDeviceKey();
    const sockets: FakeWebSocket[] = [];
    const storage = new FakeStorage();
    const pathname = `/g/${OWNER_UID}/${host.record.host_id}`;
    if (options.stored !== undefined) {
      storage.setItem(`canopy.remote.invite:${OWNER_UID}/${host.record.host_id}`, options.stored);
    }
    const location = { pathname, search: "", hash: options.hash ?? "" };
    const replaced: (string | undefined)[] = [];
    const peerHarness = createPeerHarness();
    const pins = new Map<string, GuestHostRecord>();
    const deps: Partial<GuestMountDeps> = {
      location,
      history: {
        replaceState: (_data, _unused, url) => {
          replaced.push(url);
          location.hash = "";
        },
      },
      storage,
      fetchIdentity: async () => (options.login === undefined ? IDENTITY : options.login),
      signOut: options.signOut ?? (async () => {}),
      ensureDeviceKey: async () => device,
      clearDevice: async () => {},
      createRelay: (url) =>
        new RelaySocket(url, (openUrl) => {
          const ws = new FakeWebSocket(openUrl);
          sockets.push(ws);
          return ws as unknown as WebSocket;
        }),
      isOnline: () => options.online ?? true,
      peer: {
        fetchTurn: options.fetchTurn ?? createTurnFetcher(true).fetchTurn,
        createConnection: peerHarness.factory,
        nowMs: () => 1793100000_000,
        getPin: async (ownerUid, hostId) => pins.get(guestHostKey(ownerUid, hostId)) ?? null,
        savePin: async (record) => {
          pins.set(record.key, record);
        },
      },
    };
    const done = mountGuest(root, deps);
    return { root, sockets, storage, replaced, host, device, peerHarness, done };
  }

  async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !check(); i += 1) {
      await flush();
    }
    expect(check()).toBe(true);
  }

  function inviteKey(m: Mounted): string {
    return `canopy.remote.invite:${OWNER_UID}/${m.host.record.host_id}`;
  }

  function submit(m: Mounted, value: string): void {
    const input = m.root.querySelector<HTMLInputElement>("#guest-invite-code");
    if (!input) {
      throw new Error("no invite field");
    }
    input.value = value;
    m.root.querySelector<HTMLFormElement>("#guest-invite-form")?.requestSubmit();
  }

  it("takes the fragment's code, strips it and opens the door with the canonical form", async () => {
    const m = await mount({ hash: `#invite=cnr7k3qhm9p2xabcdef.${SECRET.toLowerCase()}` });
    // Stripped before anything else ran: path only, no fragment.
    expect(m.replaced).toEqual([`/g/${OWNER_UID}/${m.host.record.host_id}`]);
    expect(m.storage.getItem(inviteKey(m))).toBe(DOTTED);
    await until(() => m.sockets.length === 1);
    // The door URL carries the door part only: the secret never rides it.
    expect(m.sockets[0]?.url).toBe(`${defaultRelayUrl()}?guest_of=${OWNER_UID}&invite=${CODE}`);
    expect(m.sockets[0]?.url).not.toContain(SECRET);
    expect(m.sockets[0]?.url).not.toContain(SECRET.toLowerCase());
    m.sockets[0]?.fail();
    await m.done;
  });

  it("keeps the secret out of the relay URL and every relay frame", async () => {
    const m = await mount({ stored: DOTTED });
    await until(() => m.sockets.length === 1);
    const ws = m.sockets[0] as FakeWebSocket;
    ws.open();
    await waitForSend(ws);
    expect(ws.url).not.toContain(SECRET);
    expect(ws.url).not.toContain(SECRET.toLowerCase());
    expect(ws.envelopes().find((e) => e.body.t === "offer")).toBeDefined();
    for (const raw of ws.sent) {
      expect(raw).not.toContain(SECRET);
      expect(raw).not.toContain(SECRET.toLowerCase());
    }
    // A full connect still carries no secret anywhere.
    ws.receive(
      `h:${m.host.record.host_id}`,
      await answerGuestOffer(m.host, IDENTITY.uid, ANSWER_SDP),
    );
    await until(() => m.peerHarness.latest().remoteDescription !== null);
    m.peerHarness.latest().firstChannel().remoteOpen();
    await m.done;
    for (const raw of ws.sent) {
      expect(raw).not.toContain(SECRET);
      expect(raw).not.toContain(SECRET.toLowerCase());
    }
  });

  it("asks for the code when the link carries none, and validates it", async () => {
    const m = await mount({});
    await m.done;
    const input = m.root.querySelector<HTMLInputElement>("#guest-invite-code");
    expect(input).not.toBeNull();
    expect(input?.closest("label")?.textContent).toContain("Invite code");
    expect(input?.getAttribute("aria-describedby")).toBe("guest-invite-hint guest-invite-error");
    expect(m.sockets).toHaveLength(0);
    // Not a code: the error is tied to the field and nothing is sent.
    submit(m, "CNR-7K3Q");
    const error = m.root.querySelector<HTMLElement>("#guest-invite-error");
    expect(error?.hidden).toBe(false);
    expect(error?.getAttribute("role")).toBe("alert");
    expect(error?.textContent).toBe(INVITE_FORMAT_ERROR);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(m.sockets).toHaveLength(0);
    // Typed lowercase with spaces: sent canonical, kept for the tab.
    submit(m, `7k3q hm9p 2xab cdef.${SECRET.toLowerCase()}`);
    await until(() => m.sockets.length === 1);
    expect(new URL(m.sockets[0]?.url ?? "").searchParams.get("invite")).toBe(CODE);
    expect(m.storage.getItem(inviteKey(m))).toBe(DOTTED);
    m.sockets[0]?.fail();
    await until(() => m.root.querySelector("#guest-invite-notice") !== null);
  });

  it("asks for a new link when the invite is a bare door part", async () => {
    const m = await mount({ stored: CODE });
    await m.done;
    expect(m.sockets).toHaveLength(0);
    expect(m.root.querySelector("#guest-invite-notice")?.textContent).toBe(NEW_INVITE_MESSAGE);

    // Same for a bare door in the link fragment or typed into the form.
    const fromHash = await mount({ hash: `#invite=${CODE}` });
    await fromHash.done;
    expect(fromHash.sockets).toHaveLength(0);
    expect(fromHash.root.querySelector("#guest-invite-notice")?.textContent).toBe(NEW_INVITE_MESSAGE);

    submit(fromHash, CODE);
    await flush();
    expect(fromHash.sockets).toHaveLength(0);
    expect(fromHash.root.querySelector("#guest-invite-notice")?.textContent).toBe(NEW_INVITE_MESSAGE);
  });

  it("asks for a new link when the host refuses the first offer", async () => {
    const m = await mount({ stored: DOTTED });
    await until(() => m.sockets.length === 1);
    const ws = m.sockets[0] as FakeWebSocket;
    ws.open();
    await waitForSend(ws);
    ws.receive(`h:${m.host.record.host_id}`, { t: "connect_fail", reason: "bad_signature" });
    await m.done;
    expect(m.root.querySelector("#guest-invite-notice")?.textContent).toBe(NEW_INVITE_MESSAGE);
    // The spent invite leaves the tab and no further offer goes out.
    expect(m.storage.getItem(inviteKey(m))).toBeNull();
    expect(m.sockets).toHaveLength(1);
    expect(ws.envelopes().filter((e) => e.body.t === "offer")).toHaveLength(1);
  });

  it("reconnects in the same tab with the stored code, no form", async () => {
    const m = await mount({ stored: DOTTED });
    await until(() => m.sockets.length === 1);
    expect(new URL(m.sockets[0]?.url ?? "").searchParams.get("invite")).toBe(CODE);
    expect(m.root.querySelector("#guest-invite-form")).toBeNull();
    m.sockets[0]?.fail();
    await m.done;
  });

  it("turns a refused door (bad_invite) into the form again, prefilled, never 'no longer paired'", async () => {
    const m = await mount({ stored: DOTTED });
    await until(() => m.sockets.length === 1);
    // The relay answers 403 bad_invite: the browser sees only a close
    // before the socket ever opened.
    m.sockets[0]?.fail();
    await m.done;
    const notice = m.root.querySelector("#guest-invite-notice");
    expect(notice?.textContent).toBe(INVITE_REFUSED_MESSAGE);
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(m.root.textContent).not.toContain("no longer paired");
    expect(m.root.querySelector<HTMLInputElement>("#guest-invite-code")?.value).toBe(DOTTED);
    // The refused code leaves the tab; a fresh one opens a fresh door.
    expect(m.storage.getItem(inviteKey(m))).toBeNull();
    const freshSecret = "MMMMMMMMMMMMMMMMMMMMMMMMMM";
    submit(m, `CNR-1111-0000-1111-0000.${freshSecret}`);
    await until(() => m.sockets.length === 2);
    expect(new URL(m.sockets[1]?.url ?? "").searchParams.get("invite")).toBe("CNR-1111-0000-1111-0000");
    expect(m.storage.getItem(inviteKey(m))).toBe(`CNR-1111-0000-1111-0000.${freshSecret}`);
    m.sockets[1]?.fail();
    await until(() => m.root.querySelector("#guest-invite-notice") !== null);
  });

  it("keeps the code and says the relay is unreachable when the browser is offline", async () => {
    const m = await mount({ stored: DOTTED, online: false });
    await until(() => m.sockets.length === 1);
    m.sockets[0]?.fail();
    await m.done;
    expect(m.root.querySelector("#guest-invite-form")).toBeNull();
    expect(m.root.textContent).toContain("Could not reach the relay");
    expect(m.storage.getItem(inviteKey(m))).toBe(DOTTED);
  });

  it("prefills a malformed fragment code with a notice instead of connecting", async () => {
    const m = await mount({ hash: "#invite=CNR-7K3Q" });
    await m.done;
    expect(m.replaced).toHaveLength(1);
    expect(m.sockets).toHaveLength(0);
    expect(m.root.querySelector("#guest-invite-notice")?.textContent).toContain("malformed");
    expect(m.root.querySelector<HTMLInputElement>("#guest-invite-code")?.value).toBe("CNR-7K3Q");
  });

  it("keeps the fragment's code through the sign-in gate", async () => {
    const m = await mount({ hash: `#invite=${DOTTED}`, login: null });
    await m.done;
    expect(m.replaced).toHaveLength(1);
    expect(m.storage.getItem(inviteKey(m))).toBe(DOTTED);
    expect(m.root.querySelector("#signin-go")).not.toBeNull();
    expect(m.sockets).toHaveLength(0);
  });

  it("says the code is spent when the door refuses it after the host let this tab in", async () => {
    const m = await mount({ stored: DOTTED });
    await until(() => m.sockets.length === 1);
    const ws = m.sockets[0] as FakeWebSocket;
    ws.open();
    await waitForSend(ws);
    const sig = await signTestAnswer(m.host.privateKey, `guest-${IDENTITY.uid}`, "", ANSWER_SDP);
    ws.receive(`h:${m.host.record.host_id}`, {
      t: "answer",
      sdp: ANSWER_SDP,
      sig,
      host_spki: m.host.record.host_spki,
    });
    await until(() => m.peerHarness.latest().remoteDescription !== null);
    m.peerHarness.latest().firstChannel().remoteOpen();
    await m.done;
    // No session list has arrived yet: the connecting stage stands in for it.
    await until(
      () => m.root.querySelector("#guest-list") !== null || m.root.querySelector("#offline-hive") !== null,
    );
    // Admission spends the secret: only the door stays in this tab.
    expect(m.storage.getItem(inviteKey(m))).toBe(CODE);
    // The peer and the relay socket drop; Retry finds the door shut: the
    // first accepted offer burned the code.
    m.peerHarness.latest().firstChannel().close();
    ws.close(1006);
    await until(() => m.root.querySelector("#guest-retry") !== null);
    m.root.querySelector<HTMLButtonElement>("#guest-retry")?.click();
    await until(() => m.sockets.length === 2);
    m.sockets[1]?.fail();
    await until(() => m.root.querySelector("#guest-invite-notice") !== null);
    expect(m.root.querySelector("#guest-invite-notice")?.textContent).toBe(INVITE_SPENT_MESSAGE);
  });

  it("sends a signed offer without bind on reconnect after admission", async () => {
    const m = await mount({ stored: DOTTED });
    await until(() => m.sockets.length === 1);
    const ws = m.sockets[0] as FakeWebSocket;
    ws.open();
    await waitForSend(ws);
    const firstOffer = ws.envelopes().find((e) => e.body.t === "offer");
    expect(typeof firstOffer?.body.bind).toBe("string");
    ws.receive(
      `h:${m.host.record.host_id}`,
      await answerGuestOffer(m.host, IDENTITY.uid, ANSWER_SDP),
    );
    await until(() => m.peerHarness.latest().remoteDescription !== null);
    m.peerHarness.latest().firstChannel().remoteOpen();
    await m.done;
    expect(m.storage.getItem(inviteKey(m))).toBe(CODE);

    // Channel closes while the relay socket stays open; Retry sends a
    // fresh offer signed by the device key, with no bind field.
    m.peerHarness.latest().firstChannel().close();
    await until(() => m.root.querySelector("#guest-retry") !== null);
    m.root.querySelector<HTMLButtonElement>("#guest-retry")?.click();
    await until(() => ws.envelopes().filter((e) => e.body.t === "offer").length === 2);
    const offers = ws.envelopes().filter((e) => e.body.t === "offer");
    const secondOffer = offers[1]?.body as {
      t: string;
      ts: string;
      sdp: string;
      pubkey: string;
      sig: string;
      bind?: string;
    };
    expect("bind" in secondOffer).toBe(false);
    expect(secondOffer.pubkey).toBe(m.device.spkiB64);
    const key = await importSpkiVerifyKey(m.device.spki);
    const text = `canopy-remote/v1/guest-offer\n${m.host.record.host_id}\n${IDENTITY.login}\n${IDENTITY.uid}\n${secondOffer.ts}\n${secondOffer.sdp}`;
    await expect(
      globalThis.crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        new Uint8Array(b64decode(secondOffer.sig)),
        new TextEncoder().encode(text),
      ),
    ).resolves.toBe(true);
    m.peerHarness.latest().close();
  });

  it("clears the TURN cache on 4003 revoke", async () => {
    clearTurnCache();
    let turnCalls = 0;
    const fetchTurn: TurnFetcher = async () => {
      turnCalls += 1;
      return {
        ok: true,
        json: async () => ({ iceServers: [{ urls: "turn:turn.example:3478" }], ttl: 14400 }),
      };
    };
    const m = await mount({ stored: DOTTED, fetchTurn });
    await until(() => m.sockets.length === 1);
    const ws = m.sockets[0] as FakeWebSocket;
    ws.open();
    await waitForSend(ws);
    expect(turnCalls).toBe(1);
    ws.close(4003);
    await m.done;
    await until(() => m.root.textContent?.includes("access revoked") === true);
    await loadIceServers(fetchTurn, {
      cacheKey: `guest:${OWNER_UID}:${m.host.record.host_id}:${IDENTITY.uid}`,
      nowMs: () => 1793100000_000,
    });
    expect(turnCalls).toBe(2);
  });

  it("clears the TURN cache on sign-out", async () => {
    clearTurnCache();
    let turnCalls = 0;
    let signedOut = 0;
    const fetchTurn: TurnFetcher = async () => {
      turnCalls += 1;
      return {
        ok: true,
        json: async () => ({ iceServers: [{ urls: "turn:turn.example:3478" }], ttl: 14400 }),
      };
    };
    const m = await mount({
      stored: DOTTED,
      fetchTurn,
      signOut: async () => {
        signedOut += 1;
      },
    });
    await until(() => m.sockets.length === 1);
    const ws = m.sockets[0] as FakeWebSocket;
    ws.open();
    await waitForSend(ws);
    expect(turnCalls).toBe(1);
    ws.receive(
      `h:${m.host.record.host_id}`,
      await answerGuestOffer(m.host, IDENTITY.uid, ANSWER_SDP),
    );
    await until(() => m.peerHarness.latest().remoteDescription !== null);
    m.peerHarness.latest().firstChannel().remoteOpen();
    await m.done;
    await until(() => m.root.querySelector("#signout-menu") !== null);
    m.root.querySelector<HTMLButtonElement>("#signout-menu")?.click();
    await until(() => signedOut === 1 && m.root.querySelector("#signin-go") !== null);
    await loadIceServers(fetchTurn, {
      cacheKey: `guest:${OWNER_UID}:${m.host.record.host_id}:${IDENTITY.uid}`,
      nowMs: () => 1793100000_000,
    });
    expect(turnCalls).toBe(2);
  });
});
