// SPDX-License-Identifier: Apache-2.0
// The guest side of the WebRTC handshake with one host, split out of
// guest.ts to keep the guest entry a readable size.

import { b64decode, idFromSpki, importSpkiVerifyKey, verifyAnswer } from "./crypto.js";
import type { DeviceKey } from "./crypto.js";
import { buildGuestOffer } from "./guest-offer.js";
import { getGuestHost, guestHostKey, saveGuestHost } from "./guest-store.js";
import type { GuestHostRecord } from "./guest-store.js";
import { asConnectFail, asIceCandidate, connectFailMessage, getTurnCapRefusal, isBye, loadIceServers, turnUrlForDevice } from "./peer.js";
import type { PeerConnectionFactory, PeerEvent, TurnFetcher } from "./peer.js";
import { DATA_CHANNEL_LABEL } from "./peer.js";
import type { RelayFrame, RelaySocket } from "./relay.js";

export interface GuestPeerDeps {
  relay: RelaySocket;
  ownerUid: number;
  hostId: string;
  device: DeviceKey;
  /** The guest's login: the host verifies the offer against it. */
  login: string;
  /** The guest's uid: the host verifies the offer against it. */
  uid: number;
  /** The unspent binding secret, or null once spent or never issued. */
  secret: string | null;
  /** Called when the host refuses the first offer as bad_signature. */
  onBadSignature?: () => void;
  fetchTurn?: TurnFetcher;
  createConnection?: PeerConnectionFactory;
  nowMs?: () => number;
  getPin?: (ownerUid: number, hostId: string) => Promise<GuestHostRecord | null>;
  savePin?: (host: GuestHostRecord) => Promise<void>;
}

interface GuestAnswerBody {
  sdp: string;
  sig: string;
  host_spki: string;
}

function asGuestAnswer(body: unknown): GuestAnswerBody | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const row = body as Record<string, unknown>;
  if (row.t !== "answer" || typeof row.sdp !== "string" || typeof row.sig !== "string") {
    return null;
  }
  // A guest answer carries the host key: without a pairing there is no
  // other way to learn it, so an answer without one is unusable.
  if (typeof row.host_spki !== "string" || row.host_spki === "") {
    return null;
  }
  return { sdp: row.sdp, sig: row.sig, host_spki: row.host_spki };
}

// F-07: the guest must not hang on the loading screen when the host's
// answer is dropped or unreadable.
export const GUEST_ANSWER_TIMEOUT_MS = 20_000;
export const GUEST_NO_ANSWER_MESSAGE =
  "The host did not answer. Ask for a new invite or try again.";

// WebRTC connection to one host as a guest: the owner's offer plus this
// browser's SPKI (the hub has no pairing row to look the key up by), and
// TOFU on the host key the answer carries, pinned apart from pairings.
// Single-use, like the owner's peer; the two handshakes stay separate
// classes because their trust roots differ.
export class GuestPeer {
  private readonly relay: RelaySocket;
  private readonly ownerUid: number;
  private readonly hostId: string;
  private readonly device: DeviceKey;
  private readonly login: string;
  private readonly uid: number;
  private readonly secret: string | null;
  private readonly onBadSignature: (() => void) | null;
  private readonly fetchTurn: TurnFetcher;
  private readonly createConnection: PeerConnectionFactory;
  private readonly nowMs: () => number;
  private readonly getPin: (ownerUid: number, hostId: string) => Promise<GuestHostRecord | null>;
  private readonly savePin: (host: GuestHostRecord) => Promise<void>;
  private readonly handlers = new Set<(ev: PeerEvent) => void>();
  private readonly queuedCandidates: RTCIceCandidateInit[] = [];
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private unsubscribe: (() => void) | null = null;
  private offerSig = "";
  private started = false;
  private state: "idle" | "starting" | "open" | "done" = "idle";
  private settleOpen: { resolve: () => void; reject: (err: Error) => void } | null = null;
  private answerTimer: ReturnType<typeof setTimeout> | null = null;
  /** The daily-budget message for this attempt, when /turn named a cap instead of minting. */
  private turnCap: string | null = null;
  /** True once a non-TURN failure (connect_fail, identity check, close) owns the error. */
  private explicitFailure = false;

  constructor(deps: GuestPeerDeps) {
    this.relay = deps.relay;
    this.ownerUid = deps.ownerUid;
    this.hostId = deps.hostId;
    this.device = deps.device;
    this.login = deps.login;
    this.uid = deps.uid;
    this.secret = deps.secret;
    this.onBadSignature = deps.onBadSignature ?? null;
    this.fetchTurn = deps.fetchTurn ?? ((url) => globalThis.fetch(url));
    this.createConnection = deps.createConnection ?? ((config) => new RTCPeerConnection(config));
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.getPin = deps.getPin ?? ((ownerUid, hostId) => getGuestHost(ownerUid, hostId));
    this.savePin = deps.savePin ?? ((host) => saveGuestHost(host));
  }

  onEvent(handler: (ev: PeerEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private emit(ev: PeerEvent): void {
    for (const handler of this.handlers) {
      handler(ev);
    }
  }

  private get target(): string {
    return `h:${this.hostId}`;
  }

  async connect(): Promise<void> {
    if (this.started) {
      throw new Error("Peer is already running");
    }
    this.started = true;
    this.state = "starting";
    // A refused daily budget still tries the direct connection; when the
    // attempt fails below, it says which cap was hit instead of a generic
    // failure. A host that speaks for itself (connect_fail) keeps its say.
    const cacheKey = `guest:${this.ownerUid}:${this.hostId}:${this.uid}`;
    try {
      const iceServers = await loadIceServers(
        (url) => this.fetchTurn(turnUrlForDevice(url === "/turn" ? `/turn?owner=${this.ownerUid}` : url, this.device.deviceId)),
        { cacheKey, nowMs: this.nowMs },
      );
      const refusal = getTurnCapRefusal(cacheKey);
      this.turnCap = refusal === null ? null : connectFailMessage(refusal.scope, refusal.resetAt);
      const pc = this.createConnection({ iceServers });
      this.pc = pc;
      const channel = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
      this.channel = channel;
      channel.onopen = () => {
        if (this.state !== "starting") {
          return;
        }
        this.state = "open";
        this.settleOpen?.resolve();
        this.settleOpen = null;
        this.emit({ type: "open" });
      };
      channel.onclose = () => this.remoteClosed();
      channel.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data === "string") {
          this.emit({ type: "message", data: ev.data });
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" && this.state === "starting" && this.turnCap !== null) {
          this.fail(this.turnCap);
          return;
        }
        this.emit({ type: "ice", state: pc.connectionState });
      };
      pc.onicecandidate = (ev: RTCPeerConnectionIceEvent) => {
        if (ev.candidate) {
          this.relay.trySend(this.target, { t: "ice", candidate: ev.candidate.toJSON() });
        }
      };
      this.unsubscribe = this.relay.onFrame((frame: RelayFrame) => {
        if (frame.from === this.target) {
          void this.onHostFrame(frame.body);
        }
      });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      if (!sdp) {
        throw new Error("Could not create an offer");
      }
      const ts = String(Math.floor(this.nowMs() / 1000));
      const guestOffer = await buildGuestOffer({
        hostId: this.hostId,
        login: this.login,
        uid: this.uid,
        ts,
        sdp,
        device: this.device,
        secret: this.secret,
      });
      this.offerSig = guestOffer.sig;
      this.relay.send(this.target, guestOffer);
      // F-07: a dropped answer must surface instead of hanging on the
      // loading screen. The timer dies with a valid answer or the peer.
      this.clearAnswerTimer();
      this.answerTimer = setTimeout(() => {
        this.fail(GUEST_NO_ANSWER_MESSAGE);
      }, GUEST_ANSWER_TIMEOUT_MS);
      await new Promise<void>((resolve, reject) => {
        this.settleOpen = { resolve, reject };
      });
    } catch (err) {
      this.teardown(true);
      if (this.turnCap !== null && !this.explicitFailure) {
        throw new Error(this.turnCap);
      }
      throw err instanceof Error ? err : new Error("Connection failed");
    }
  }

  // Session-layer frames to the host. False when there is no open data
  // channel; the caller decides whether to retry or drop.
  send(data: string): boolean {
    if (this.state !== "open" || !this.channel || this.channel.readyState !== "open") {
      return false;
    }
    try {
      this.channel.send(data);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.state === "starting") {
      this.explicitFailure = true;
      this.settleOpen?.reject(new Error("Connection closed"));
      this.settleOpen = null;
    }
    this.teardown(true);
  }

  /** A refused daily budget says which cap was hit; a host that speaks for itself keeps its say. */
  private fail(reason: string, preferCap = true): void {
    if (this.state === "done") {
      return;
    }
    if (!preferCap) {
      this.explicitFailure = true;
    }
    const said = preferCap ? (this.turnCap ?? reason) : reason;
    this.settleOpen?.reject(new Error(said));
    this.settleOpen = null;
    this.teardown(true);
    this.emit({ type: "failed", reason: said });
  }

  private remoteClosed(): void {
    if (this.state === "done") {
      return;
    }
    this.explicitFailure = true;
    this.settleOpen?.reject(new Error("Connection closed before it opened"));
    this.settleOpen = null;
    this.teardown(false);
    this.emit({ type: "closed" });
  }

  private async onHostFrame(body: unknown): Promise<void> {
    if (this.state === "done" || this.state === "idle") {
      return;
    }
    const failReason = asConnectFail(body);
    if (failReason !== null) {
      if (failReason === "bad_signature") {
        this.onBadSignature?.();
      }
      this.fail(connectFailMessage(failReason), false);
      return;
    }
    if (isBye(body)) {
      this.remoteClosed();
      return;
    }
    const candidate = asIceCandidate(body);
    if (candidate !== null) {
      await this.addRemoteCandidate(candidate);
      return;
    }
    const answer = asGuestAnswer(body);
    if (answer !== null) {
      await this.onAnswer(answer);
      return;
    }
    // F-07: an answer frame the guest cannot parse fails at once instead
    // of hanging on the loading screen. Anything else is ignored, and a
    // late duplicate after a valid answer landed is ignored too.
    if (
      typeof body === "object" &&
      body !== null &&
      (body as Record<string, unknown>).t === "answer" &&
      !this.pc?.remoteDescription
    ) {
      this.fail(GUEST_NO_ANSWER_MESSAGE);
    }
  }

  private clearAnswerTimer(): void {
    if (this.answerTimer !== null) {
      clearTimeout(this.answerTimer);
      this.answerTimer = null;
    }
  }

  // Trust on first use: the presented key must hash to the linked host id
  // and match the pin when one exists; the answer signature verifies
  // against the pinned key, never the presented one. A first visit pins
  // only after the signature verifies.
  private async onAnswer(answer: GuestAnswerBody): Promise<void> {
    if (!this.pc || this.offerSig === "") {
      return;
    }
    if (this.pc.remoteDescription) {
      return;
    }
    let presented: Uint8Array;
    try {
      presented = b64decode(answer.host_spki);
    } catch {
      this.fail("Host identity check failed", false);
      return;
    }
    let presentedId: string;
    try {
      presentedId = await idFromSpki(presented);
    } catch {
      this.fail("Host identity check failed", false);
      return;
    }
    if (presentedId !== this.hostId) {
      this.fail("Host identity check failed", false);
      return;
    }
    let pinned: GuestHostRecord | null;
    try {
      pinned = await this.getPin(this.ownerUid, this.hostId);
    } catch {
      this.fail("Host identity check failed", false);
      return;
    }
    if (pinned !== null && pinned.host_spki !== answer.host_spki) {
      this.fail("Host identity check failed", false);
      return;
    }
    let hostKey: CryptoKey;
    try {
      hostKey = await importSpkiVerifyKey(b64decode(pinned?.host_spki ?? answer.host_spki));
    } catch {
      this.fail("Host identity check failed", false);
      return;
    }
    // verifyAnswer decodes the signature first: undecodable base64
    // throws instead of returning false, and must fail like a forgery.
    let valid: boolean;
    try {
      valid = await verifyAnswer(
        hostKey,
        // The host signs a guest answer for the guest, not for this browser's
        // key: `guest-<uid>` with an empty offer-signature slot. The uid is
        // the signed-in session's, never a field of the answer.
        `guest-${this.uid}`,
        "",
        answer.sdp,
        answer.sig,
      );
    } catch {
      this.fail("Host identity check failed", false);
      return;
    }
    if (!valid) {
      this.fail("Host identity check failed", false);
      return;
    }
    try {
      await this.pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    } catch {
      this.fail("Connection failed");
      return;
    }
    // F-07: a valid answer stops the no-answer clock; the channel open
    // follows on its own.
    this.clearAnswerTimer();
    if (pinned === null) {
      try {
        await this.savePin({
          key: guestHostKey(this.ownerUid, this.hostId),
          owner_uid: this.ownerUid,
          host_id: this.hostId,
          host_spki: answer.host_spki,
          label: "",
        });
      } catch {
        this.fail("Host identity check failed", false);
        return;
      }
    }
    const queued = this.queuedCandidates.splice(0, this.queuedCandidates.length);
    for (const init of queued) {
      await this.addRemoteCandidate(init);
    }
  }

  private async addRemoteCandidate(init: RTCIceCandidateInit): Promise<void> {
    if (!this.pc || this.state === "done") {
      return;
    }
    if (!this.pc.remoteDescription) {
      this.queuedCandidates.push(init);
      return;
    }
    try {
      await this.pc.addIceCandidate(init);
    } catch {
      // A malformed candidate must not kill the connection.
    }
  }

  private teardown(sendBye: boolean): void {
    const first = this.state !== "done";
    this.state = "done";
    // F-07: leaving the view (close, fail, remote close) stops the clock.
    this.clearAnswerTimer();
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.channel) {
      this.channel.onopen = null;
      this.channel.onclose = null;
      this.channel.onmessage = null;
      try {
        this.channel.close();
      } catch {
        // Already closed.
      }
      this.channel = null;
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.onicecandidate = null;
      try {
        this.pc.close();
      } catch {
        // Already closed.
      }
      this.pc = null;
    }
    if (sendBye && first && this.offerSig !== "") {
      this.relay.trySend(this.target, { t: "bye" });
    }
  }
}
