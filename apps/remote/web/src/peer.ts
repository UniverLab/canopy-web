// SPDX-License-Identifier: Apache-2.0
// WebRTC connection to one host: TURN fetch, signed offer/answer through the
// relay, trickled ICE, one ordered data channel. Single-use: the connection
// manager builds a fresh peer per attempt.

import { b64decode, importSpkiVerifyKey, signOffer, verifyAnswer } from "./crypto.js";
import type { DeviceKey } from "./crypto.js";
import { IceRestartController, isPairedState } from "./ice-restart.js";
import type { RelayFrame, RelaySocket } from "./relay.js";
import type { HostRecord } from "./store.js";

export const DATA_CHANNEL_LABEL = "canopy-session-v1";

export type PeerConnectionFactory = (config: RTCConfiguration) => RTCPeerConnection;
export type TurnFetcher = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** A refused /turn daily budget: which cap was hit and when it resets (epoch milliseconds). */
export interface TurnCapRefusal {
  scope: "daily" | "per_account";
  resetAt: number;
}

/** When the daily budget resets, as the cap messages say it. */
function formatReset(resetAt?: number): string {
  if (resetAt === undefined) {
    return "tomorrow";
  }
  const at = new Date(resetAt);
  return Number.isNaN(at.getTime()) ? "tomorrow" : at.toUTCString();
}

export function connectFailMessage(reason: string, resetAt?: number): string {
  if (reason === "unknown_device") {
    return "This browser is no longer paired";
  }
  if (reason === "stale") {
    return "Clock skew: check this device's time";
  }
  if (reason === "busy") {
    return "Too many devices connected";
  }
  if (reason === "forbidden") {
    return "This host is not shared with you";
  }
  // Both spellings: the wire error (`*_limited`) and the refusal scope the
  // peers pass through (`daily` / `per_account`).
  if (reason === "per_account_limited" || reason === "per_account") {
    return (
      `you reached your maximum for today (resets ${formatReset(resetAt)}). ` +
      "Updating canopy on the computer may help, since older versions use up one credential per connection. " +
      "Some networks cannot connect without the relay."
    );
  }
  if (reason === "daily_limited" || reason === "daily") {
    return (
      `the relay is full today (resets ${formatReset(resetAt)}). ` +
      "Some networks cannot connect without the relay, so this device may stay offline until then."
    );
  }
  return `Connection failed (${reason})`;
}

/** True when `body` refuses a /turn daily budget: which cap and when it resets. */
export function parseTurnCapBody(body: unknown): TurnCapRefusal | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const { error, resetAt } = body as Record<string, unknown>;
  if (error !== "daily_limited" && error !== "per_account_limited") {
    return null;
  }
  if (typeof resetAt !== "number" || !Number.isFinite(resetAt) || resetAt <= 0) {
    return null;
  }
  return {
    scope: error === "daily_limited" ? "daily" : "per_account",
    resetAt,
  };
}

export type PeerEvent =
  | { type: "open" }
  | { type: "closed" }
  | { type: "failed"; reason: string }
  | { type: "message"; data: string }
  | { type: "ice"; state: string }
  | { type: "restarts_exhausted" };

export interface PeerDeps {
  relay: RelaySocket;
  host: HostRecord;
  device: DeviceKey;
  fetchTurn?: TurnFetcher;
  createConnection?: PeerConnectionFactory;
  nowMs?: () => number;
}

interface AnswerBody {
  sdp: string;
  sig: string;
}

function asAnswer(body: unknown): AnswerBody | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { t, sdp, sig } = body as Record<string, unknown>;
  if (t !== "answer" || typeof sdp !== "string" || typeof sig !== "string") {
    return null;
  }
  return { sdp, sig };
}

// Shared with the guest peer: the trickle, refuse and farewell bodies are
// identical for both roles; only the offer and the answer differ.
export function asIceCandidate(body: unknown): RTCIceCandidateInit | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { t, candidate } = body as Record<string, unknown>;
  const raw = typeof candidate === "string" ? { candidate } : candidate;
  if (t !== "ice" || typeof raw !== "object" || raw === null) {
    return null;
  }
  const { candidate: line, sdpMid, sdpMLineIndex } = raw as Record<string, unknown>;
  if (typeof line !== "string") {
    return null;
  }
  const mid = typeof sdpMid === "string" ? sdpMid : null;
  return {
    candidate: line,
    sdpMid: mid,
    // Hosts trickle bare candidates, and a browser rejects one that names no
    // section. The session has a single data section, so it is the first.
    sdpMLineIndex: typeof sdpMLineIndex === "number" ? sdpMLineIndex : mid === null ? 0 : null,
  };
}

export function asConnectFail(body: unknown): string | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { t, reason } = body as Record<string, unknown>;
  if (t !== "connect_fail" || typeof reason !== "string") {
    return null;
  }
  return reason;
}

export function isBye(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as Record<string, unknown>).t === "bye"
  );
}

// Backup ICE servers when /turn fails: one attempt, then this list, no retry.
// Mirrors the host fallback FALLBACK_STUN_URL in
// harness-canopy/src/remote/peer_ice.rs. Keep the URIs identical; if the host
// list ever changes, update this one literal.
export const FALLBACK_STUN_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

// How long the /turn fetch may hang before it counts as failed. A browser
// fetch on a dying radio can take minutes to settle; the attempt must not
// wait that long for ICE servers it can live without.
export const TURN_FETCH_TIMEOUT_MS = 10000;

/**
 * The /turn URL with this browser's device id named, so the relay can
 * revoke the credentials issued to this device when the host removes it.
 */
export function turnUrlForDevice(url: string, deviceId: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}device_id=${encodeURIComponent(deviceId)}`;
}

function fetchTurnWithTimeout(fetchTurn: TurnFetcher): Promise<{ ok: boolean; json(): Promise<unknown> }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("/turn fetch timed out")), TURN_FETCH_TIMEOUT_MS);
  });
  return Promise.race([fetchTurn("/turn"), timeout]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer);
    }
  });
}

// Cached TURN credentials: the relay mints them valid for hours and states
// that lifetime as `ttl` in its answer. New connections reuse them while at
// least half of it remains, so a session on a TURN-bound network survives
// past the old quarter-hour expiry and reconnects stop spending an hourly
// grant each. Held in memory and in the tab's `sessionStorage` (key
// `canopy.remote.turn`) so a reload of the same tab reuses them; never
// written to logs or long-lived storage. Dropped when the tab closes, and
// cleared on sign-out, an ended session, or a change of account or host
// (see clearTurnCache).
interface TurnCacheEntry {
  servers: RTCIceServer[];
  fetchedAtMs: number;
  ttlS: number;
}

const turnCache = new Map<string, TurnCacheEntry>();
let turnCacheEpoch = 0;

/** The last daily-budget refusal per cache key: named by loadIceServers, read by the peers when an attempt fails. */
const turnCapByKey = new Map<string, TurnCapRefusal>();

/** The latest daily-budget refusal for `cacheKey`, if /turn named one and no credential has landed since. */
export function getTurnCapRefusal(cacheKey: string): TurnCapRefusal | null {
  return turnCapByKey.get(cacheKey) ?? null;
}

/** The sessionStorage slice the same-tab reload reuses. Memory only when storage is denied. */
const TURN_SESSION_KEY = "canopy.remote.turn";

function sessionStore(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** True when `value` is a reusable cached credential: servers plus a positive lifetime. */
function isTurnCacheEntry(value: unknown): value is TurnCacheEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    Array.isArray(entry["servers"]) &&
    (entry["servers"] as unknown[]).length > 0 &&
    typeof entry["fetchedAtMs"] === "number" &&
    Number.isFinite(entry["fetchedAtMs"]) &&
    typeof entry["ttlS"] === "number" &&
    Number.isFinite(entry["ttlS"]) &&
    (entry["ttlS"] as number) > 0
  );
}

/** One cached credential from the same tab's earlier fetch, or null when none is reusable. */
function readSessionTurnEntry(cacheKey: string): TurnCacheEntry | null {
  let raw: string | null = null;
  try {
    raw = sessionStore()?.getItem(TURN_SESSION_KEY) ?? null;
  } catch {
    return null;
  }
  if (raw === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const entry = (parsed as Record<string, unknown>)[cacheKey];
  return isTurnCacheEntry(entry) ? entry : null;
}

/** Remember one credential for a same-tab reload. Best effort: a denied storage only loses the reload reuse. */
function writeSessionTurnEntry(cacheKey: string, entry: TurnCacheEntry): void {
  try {
    const store = sessionStore();
    if (store === null) {
      return;
    }
    let parsed: Record<string, unknown> = {};
    try {
      const raw = store.getItem(TURN_SESSION_KEY);
      const decoded: unknown = raw === null ? {} : JSON.parse(raw);
      if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
        parsed = decoded as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
    parsed[cacheKey] = entry;
    store.setItem(TURN_SESSION_KEY, JSON.stringify(parsed));
  } catch {
    // A browser that cannot remember still connects; it just refetches.
  }
}

/** Discard cached TURN credentials: sign-out, session end, account/host change. */
export function clearTurnCache(): void {
  turnCacheEpoch += 1;
  turnCache.clear();
  turnCapByKey.clear();
  try {
    sessionStore()?.removeItem(TURN_SESSION_KEY);
  } catch {
    // Forgetting is best effort; a stale hint self-heals on the next fetch.
  }
}

function readTurnTtl(data: unknown): number | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const ttl = (data as { ttl?: unknown }).ttl;
  return typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0 ? ttl : null;
}

// Loads TURN credentials from the relay. Never throws: on any /turn failure
// (network error, non-2xx, malformed body) it warns and continues with the
// backup STUN servers so one failing endpoint never aborts the connection.
export async function loadIceServers(
  fetchTurn: TurnFetcher,
  options?: { cacheKey?: string; nowMs?: () => number },
): Promise<RTCIceServer[]> {
  const fallback = (): RTCIceServer[] => [...FALLBACK_STUN_ICE_SERVERS];
  const nowMs = options?.nowMs ?? (() => Date.now());
  const cacheKey = options?.cacheKey ?? "turn";
  const cached = turnCache.get(cacheKey);
  if (cached !== undefined) {
    const elapsed = nowMs() - cached.fetchedAtMs;
    if (elapsed >= 0 && elapsed <= (cached.ttlS * 1000) / 2) {
      return [...cached.servers];
    }
  }
  // A same-tab reload starts with empty memory but keeps sessionStorage:
  // reuse the credential the tab already holds instead of spending another.
  const sess = readSessionTurnEntry(cacheKey);
  if (sess !== null) {
    const elapsed = nowMs() - sess.fetchedAtMs;
    if (elapsed >= 0 && elapsed <= (sess.ttlS * 1000) / 2) {
      turnCache.set(cacheKey, { servers: [...sess.servers], fetchedAtMs: sess.fetchedAtMs, ttlS: sess.ttlS });
      return [...sess.servers];
    }
  }
  const epoch = turnCacheEpoch;
  let res: { ok: boolean; json(): Promise<unknown> };
  try {
    res = await fetchTurnWithTimeout(fetchTurn);
  } catch (err) {
    if (epoch === turnCacheEpoch) {
      turnCapByKey.delete(cacheKey);
    }
    console.warn(
      `remote: /turn fetch failed (${err instanceof Error ? err.message : String(err)}); falling back to STUN`,
    );
    return fallback();
  }
  if (!res.ok) {
    // A refused daily budget still tries the direct connection: STUN now,
    // and the named cap waits for the peer to say if the attempt fails.
    let refusal: TurnCapRefusal | null = null;
    try {
      refusal = parseTurnCapBody(await res.json());
    } catch {
      refusal = null;
    }
    if (refusal !== null) {
      if (epoch === turnCacheEpoch) {
        turnCapByKey.set(cacheKey, refusal);
      }
      console.warn(
        `remote: /turn refused the daily budget (${refusal.scope}); falling back to STUN`,
      );
    } else {
      if (epoch === turnCacheEpoch) {
        turnCapByKey.delete(cacheKey);
      }
      console.warn("remote: /turn returned a non-2xx response; falling back to STUN");
    }
    return fallback();
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch (err) {
    if (epoch === turnCacheEpoch) {
      turnCapByKey.delete(cacheKey);
    }
    console.warn(
      `remote: /turn returned an unreadable body (${err instanceof Error ? err.message : String(err)}); falling back to STUN`,
    );
    return fallback();
  }
  const servers = Array.isArray(data)
    ? data
    : (data as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(servers)) {
    if (epoch === turnCacheEpoch) {
      turnCapByKey.delete(cacheKey);
    }
    console.warn("remote: /turn returned a malformed body; falling back to STUN");
    return fallback();
  }
  if (servers.length === 0) {
    if (epoch === turnCacheEpoch) {
      turnCapByKey.delete(cacheKey);
    }
    console.warn("remote: /turn returned no ICE servers; falling back to STUN");
    return fallback();
  }
  const ttl = readTurnTtl(data);
  if (epoch === turnCacheEpoch) {
    if (ttl !== null) {
      const entry: TurnCacheEntry = {
        servers: [...(servers as RTCIceServer[])],
        fetchedAtMs: nowMs(),
        ttlS: ttl,
      };
      turnCache.set(cacheKey, entry);
      // A same-tab reload reuses this without asking for another.
      writeSessionTurnEntry(cacheKey, entry);
    }
    // A landed credential clears the named cap: the attempt is relayed.
    turnCapByKey.delete(cacheKey);
  }
  return servers as RTCIceServer[];
}

export class HostPeer {
  private readonly relay: RelaySocket;
  private readonly host: HostRecord;
  private readonly device: DeviceKey;
  private readonly fetchTurn: TurnFetcher;
  private readonly createConnection: PeerConnectionFactory;
  private readonly nowMs: () => number;
  private readonly handlers = new Set<(ev: PeerEvent) => void>();
  private readonly queuedCandidates: RTCIceCandidateInit[] = [];
  private readonly iceRestart = new IceRestartController(
    () => { void this.sendRestartOffer(); },
    () => { this.emit({ type: "restarts_exhausted" }); },
  );
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private unsubscribe: (() => void) | null = null;
  private hostKey: CryptoKey | null = null;
  private offerSig = "";
  private awaitingAnswer: "none" | "initial" | "restart" = "none";
  private started = false;
  private state: "idle" | "starting" | "open" | "done" = "idle";
  private settleOpen: { resolve: () => void; reject: (err: Error) => void } | null = null;
  /** The daily-budget message for this attempt, when /turn named a cap instead of minting. */
  private turnCap: string | null = null;
  /** True once a non-TURN failure (connect_fail, identity check, close) owns the error. */
  private explicitFailure = false;

  getTurnCapMessage(): string | null {
    return this.turnCap;
  }

  constructor(deps: PeerDeps) {
    this.relay = deps.relay;
    this.host = deps.host;
    this.device = deps.device;
    this.fetchTurn = deps.fetchTurn ?? ((url) => globalThis.fetch(url));
    this.createConnection = deps.createConnection ?? ((config) => new RTCPeerConnection(config));
    this.nowMs = deps.nowMs ?? (() => Date.now());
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
    return `h:${this.host.host_id}`;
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
    const cacheKey = `host:${this.host.host_id}`;
    const turnCap = (): string | null => {
      const refusal = getTurnCapRefusal(cacheKey);
      return refusal === null ? null : connectFailMessage(refusal.scope, refusal.resetAt);
    };
    try {
      const deviceId = this.device.deviceId;
      const iceServers = await loadIceServers((url) => this.fetchTurn(turnUrlForDevice(url, deviceId)), {
        cacheKey,
        nowMs: this.nowMs,
      });
      this.turnCap = turnCap();
      this.hostKey = await importSpkiVerifyKey(b64decode(this.host.host_spki));
      const pc = this.createConnection({ iceServers });
      this.pc = pc;
      const channel = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
      this.channel = channel;
      channel.onopen = () => {
        if (this.state !== "starting") {
          return;
        }
        this.iceRestart.markPaired();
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
        if (isPairedState(pc.connectionState)) {
          this.iceRestart.markPaired();
        }
        this.emit({ type: "ice", state: pc.connectionState });
      };
      pc.oniceconnectionstatechange = () => {
        if (isPairedState(pc.iceConnectionState)) {
          this.iceRestart.markPaired();
        }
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
      this.offerSig = await signOffer(this.device.privateKey, this.host.host_id, ts, sdp);
      this.awaitingAnswer = "initial";
      this.relay.send(this.target, {
        t: "offer",
        device_id: this.device.deviceId,
        ts,
        sdp,
        sig: this.offerSig,
      });
      await new Promise<void>((resolve, reject) => {
        this.settleOpen = { resolve, reject };
      });
    } catch (err) {
      this.teardown(true);
      const cap = turnCap();
      if (cap !== null && !this.explicitFailure) {
        throw new Error(cap);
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
      if (this.awaitingAnswer === "restart") {
        this.awaitingAnswer = "none";
        this.iceRestart.stop();
        return;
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
    const answer = asAnswer(body);
    if (answer !== null) {
      await this.onAnswer(answer);
    }
  }

  private hasSelectedPair(): boolean {
    if (this.state === "open" || !this.pc) {
      return true;
    }
    return isPairedState(this.pc.iceConnectionState) || isPairedState(this.pc.connectionState);
  }

  private async onAnswer(answer: AnswerBody): Promise<void> {
    if (!this.pc || !this.hostKey || this.offerSig === "") {
      return;
    }
    if (this.state !== "starting" || this.awaitingAnswer === "none") {
      return;
    }
    const kind = this.awaitingAnswer;
    const offerSig = this.offerSig;
    this.awaitingAnswer = "none";
    const pc = this.pc;
    let valid: boolean;
    try {
      valid = await verifyAnswer(this.hostKey, this.device.deviceId, offerSig, answer.sdp, answer.sig);
    } catch {
      valid = false;
    }
    if (this.state !== "starting" || this.pc !== pc) {
      return;
    }
    if (!valid) {
      if (kind === "restart") {
        this.iceRestart.stop();
        return;
      }
      this.fail("Host identity check failed", false);
      return;
    }
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    } catch {
      if (this.state !== "starting" || this.pc !== pc) {
        return;
      }
      if (kind === "restart") {
        this.iceRestart.stop();
        return;
      }
      this.fail("Connection failed");
      return;
    }
    if (this.state !== "starting" || this.pc !== pc) {
      return;
    }
    const queued = this.queuedCandidates.splice(0, this.queuedCandidates.length);
    for (const init of queued) {
      await this.addRemoteCandidate(init);
    }
    if (this.state === "starting" && !this.hasSelectedPair()) {
      this.iceRestart.onAnswerApplied();
    }
  }

  private async sendRestartOffer(): Promise<void> {
    if (this.state !== "starting" || !this.pc || this.hasSelectedPair()) {
      this.iceRestart.markPaired();
      return;
    }
    const pc = this.pc;
    try {
      const offer = await pc.createOffer({ iceRestart: true });
      if (this.state !== "starting" || this.pc !== pc || this.iceRestart.stopped) {
        return;
      }
      await pc.setLocalDescription(offer);
      if (this.state !== "starting" || this.pc !== pc || this.iceRestart.stopped) {
        return;
      }
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      if (!sdp) {
        throw new Error("Could not create a restart offer");
      }
      const ts = String(Math.floor(this.nowMs() / 1000));
      const sig = await signOffer(this.device.privateKey, this.host.host_id, ts, sdp);
      if (this.state !== "starting" || this.pc !== pc || this.iceRestart.stopped) {
        return;
      }
      this.offerSig = sig;
      this.awaitingAnswer = "restart";
      this.relay.send(this.target, { t: "offer", device_id: this.device.deviceId, ts, sdp, sig });
    } catch {
      this.awaitingAnswer = "none";
      this.iceRestart.stop();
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
    this.iceRestart.stop();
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
      this.pc.oniceconnectionstatechange = null;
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
