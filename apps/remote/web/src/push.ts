// SPDX-License-Identifier: Apache-2.0
// Web Push against one host at a time: whether the control shows, the
// subscribe/unsubscribe round trips, and the sign-out cleanup. Each host
// signs its pushes with its own VAPID key and a browser subscription is
// bound to the single key it was created with, so the same worker script
// registers once per host under /push/<host id>/ and each registration
// holds that host's subscription alone. Turning one host off removes
// only that host's registration; signing out clears every /push/ scope.

import { view } from "./crypto.js";
import {
  buildPushKey,
  buildPushSubscribe,
  buildPushUnsubscribe,
  newReqId,
} from "./protocol.js";
import { PushKinds } from "./push-kinds.js";
import type { KindsModel } from "./push-kinds.js";
import type { PushPrefsReply } from "./push-protocol.js";
import { CLOSED_MESSAGE, waitActive, withReplyLimit } from "./push-wait.js";
import { formatPushRegistrationError } from "./push-failure.js";

/** One host's push scope: the id percent-encoded, so no id escapes it. */
export function pushScope(hostId: string): string {
  return `/push/${encodeURIComponent(hostId)}/`;
}

/** A host's control state: the row renders exactly this, never a guess. */
export type PushStatus = "off" | "busy" | "on" | "blocked";

export interface HostPush {
  supported: boolean;
  status: PushStatus;
  note: string | null;
}

type PendingKind = "key" | "sub" | "unsub";

interface Pending {
  hostId: string;
  kind: PendingKind;
  resolve: (value: string) => void;
  reject: (err: Error) => void;
}

export interface PushControllerDeps {
  send: (data: string) => boolean;
  /** Repaint the control after every state change. */
  onChange: () => void;
}

// base64url without padding, as the host's push_key answers it.
function keyToBytes(key: string): Uint8Array {
  const padded = key + "=".repeat((4 - (key.length % 4)) % 4);
  const standard = padded.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(standard);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function serviceWorker(): ServiceWorkerContainer | null {
  try {
    return globalThis.navigator?.serviceWorker ?? null;
  } catch {
    return null;
  }
}

function pushSupported(): boolean {
  try {
    return (
      "Notification" in globalThis &&
      "PushManager" in globalThis &&
      serviceWorker() !== null
    );
  } catch {
    return false;
  }
}

/** Every push registration of this browser, whatever host it belongs to. */
async function pushRegistrations(): Promise<ServiceWorkerRegistration[]> {
  const worker = serviceWorker();
  if (!worker?.getRegistrations) {
    return [];
  }
  try {
    const regs = await worker.getRegistrations();
    return regs.filter((reg) => reg.scope.includes("/push/"));
  } catch {
    return [];
  }
}

async function dropRegistration(reg: ServiceWorkerRegistration): Promise<void> {
  try {
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await sub.unsubscribe();
    }
  } catch {
    // An already-gone subscription still leaves a registration to drop.
  }
  try {
    await reg.unregister();
  } catch {
    // Best effort: sign-out must never fail on a stale registration.
  }
}

/** The subscription this browser holds for a host, or null; never creates one. */
async function existingSubscription(hostId: string): Promise<PushSubscription | null> {
  try {
    const worker = serviceWorker();
    const reg = worker?.getRegistration
      ? await worker.getRegistration(pushScope(hostId))
      : undefined;
    return (await reg?.pushManager.getSubscription()) ?? null;
  } catch {
    return null;
  }
}

/** Sign-out cleanup: every host's subscription and registration goes. */
export async function clearAllPushSubscriptions(): Promise<void> {
  for (const reg of await pushRegistrations()) {
    await dropRegistration(reg);
  }
}

export class PushController {
  private readonly send: (data: string) => boolean;
  private readonly onChange: () => void;
  private readonly hosts = new Map<string, HostPush>();
  private readonly pending = new Map<string, Pending>();
  /** The per-kind switches of the shown host. */
  readonly kinds: PushKinds;
  private kindsFeature = false;

  constructor(deps: PushControllerDeps) {
    this.send = deps.send;
    this.onChange = deps.onChange;
    this.kinds = new PushKinds({ send: deps.send, onChange: deps.onChange });
  }

  private defaultSupported = false;

  /** The host's hello: the row shows only for an owner with the feature. */
  handleHello(features: string[], isOwner: boolean): void {
    this.defaultSupported = isOwner && features.includes("push");
    this.kindsFeature = features.includes("push_kinds");
    for (const host of this.hosts.values()) {
      host.supported = this.defaultSupported;
    }
    this.onChange();
  }

  private host(id: string): HostPush {
    let row = this.hosts.get(id);
    if (!row) {
      row = { supported: this.defaultSupported, status: "off", note: null };
      this.hosts.set(id, row);
    }
    return row;
  }

  /** Whether the row shows for this host at all. */
  supports(id: string): boolean {
    return this.host(id).supported;
  }

  /**
   * The switches show only on a host with push on for this device and the
   * host's push_kinds feature; then the shown host's choices are asked for.
   */
  kindsFor(id: string): KindsModel | null {
    const row = this.host(id);
    if (!this.kindsFeature || !row.supported) {
      this.kinds.hide();
      return null;
    }
    // Off keeps the model: turning on again in this page shows the same choices.
    if (row.status !== "on") {
      return null;
    }
    this.kinds.show(id);
    return this.kinds.model();
  }

  /** A push_prefs answer: settles the switches' request, when ours. */
  handlePrefs(reply: PushPrefsReply): void {
    this.kinds.handlePrefs(reply);
  }

  /** The row's exact state: status text plus the note below it. */
  state(id: string): HostPush {
    return { ...this.host(id) };
  }

  /** A key reply: resolves its requestor, true when it was ours. */
  handleKey(reply: { req: string; key: string }): boolean {
    const next = this.pending.get(reply.req);
    if (!next || next.kind !== "key") {
      return false;
    }
    this.pending.delete(reply.req);
    next.resolve(reply.key);
    return true;
  }

  /** An ok: settles its subscribe or unsubscribe, true when it was ours. */
  handleOk(req: string): boolean {
    const next = this.pending.get(req);
    if (!next || next.kind === "key") {
      return false;
    }
    this.pending.delete(req);
    next.resolve(req);
    return true;
  }

  /** An error: fails its request with the host's message, when ours. */
  handleError(req: string | null, message: string): boolean {
    if (this.kinds.handleError(req)) {
      return true;
    }
    if (req === null) {
      return false;
    }
    const next = this.pending.get(req);
    if (!next) {
      return false;
    }
    this.pending.delete(req);
    next.reject(new Error(message));
    return true;
  }

  /** A reply to a request; the wait ends after the reply limit. */
  private waitFor(kind: PendingKind, hostId: string, req: string): Promise<string> {
    const answered = new Promise<string>((resolve, reject) => {
      this.pending.set(req, { hostId, kind, resolve, reject });
    });
    return withReplyLimit(answered, () => {
      this.pending.delete(req);
    });
  }

  /** Every request still waiting fails at once: the channel has closed. */
  handleClosed(): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const next of waiting) {
      next.reject(new Error(CLOSED_MESSAGE));
    }
  }

  private async askKey(hostId: string): Promise<string> {
    const req = newReqId();
    const answered = this.waitFor("key", hostId, req);
    if (!this.send(buildPushKey(req))) {
      this.pending.delete(req);
      void answered.catch(() => undefined);
      throw new Error("Could not reach the host");
    }
    return answered;
  }

  private async tellHost(hostId: string, kind: PendingKind, req: string, frame: string): Promise<void> {
    const answered = this.waitFor(kind, hostId, req);
    if (!this.send(frame)) {
      this.pending.delete(req);
      void answered.catch(() => undefined);
      throw new Error("Could not reach the host");
    }
    await answered;
  }

  /**
   * Turn notifications on: called from the user's tap, so the permission
   * prompt belongs to that gesture. The row moves only on real answers —
   * a refusal or a failure lands as a note, never as a silent nothing.
   */
  async turnOn(hostId: string): Promise<void> {
    const row = this.host(hostId);
    if (!row.supported || row.status === "busy") {
      return;
    }
    if (!pushSupported()) {
      row.status = "off";
      row.note = "This browser cannot show notifications.";
      this.onChange();
      return;
    }
    row.status = "busy";
    row.note = null;
    this.onChange();
    try {
      if (Notification.permission !== "granted") {
        const answer = await Notification.requestPermission();
        if (answer !== "granted") {
          row.status = answer === "denied" ? "blocked" : "off";
          row.note =
            answer === "denied"
              ? "Notifications are blocked for this site. Allow them in the browser's site settings, then try again."
              : "The permission prompt was dismissed. Tap again to allow notifications.";
          this.onChange();
          return;
        }
      }
      const key = await this.askKey(hostId);
      const worker = serviceWorker();
      if (!worker) {
        throw new Error("This browser cannot show notifications.");
      }
      let sub: PushSubscription;
      try {
        const reg = await worker.register("/push-sw.js", { scope: pushScope(hostId) });
        await waitActive(reg);
        const existing = await reg.pushManager.getSubscription();
        sub =
          existing ??
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: view(keyToBytes(key)),
          }));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not turn notifications on";
        throw new Error(formatPushRegistrationError(message));
      }
      const json = sub.toJSON();
      const keys = json.keys ?? {};
      if (!json.endpoint || !keys.p256dh || !keys.auth) {
        throw new Error("The subscription came back incomplete");
      }
      const req = newReqId();
      await this.tellHost(
        hostId,
        "sub",
        req,
        buildPushSubscribe(req, json.endpoint, keys.p256dh, keys.auth),
      );
      row.status = "on";
      row.note = null;
    } catch (err) {
      row.status = "off";
      row.note = err instanceof Error ? err.message : "Could not turn notifications on";
    }
    this.onChange();
  }

  /** Turn notifications off: unsubscribe, tell the host, drop the scope. */
  async turnOff(hostId: string): Promise<void> {
    const row = this.host(hostId);
    if (!row.supported || row.status === "busy") {
      return;
    }
    row.status = "busy";
    row.note = null;
    this.onChange();
    try {
      const worker = serviceWorker();
      const reg = worker?.getRegistration
        ? await worker.getRegistration(pushScope(hostId))
        : undefined;
      if (reg) {
        try {
          const sub = await reg.pushManager.getSubscription();
          if (sub) {
            await sub.unsubscribe();
          }
        } catch {
          // An already-gone subscription still owes the host its goodbye.
        }
      }
      const req = newReqId();
      await this.tellHost(hostId, "unsub", req, buildPushUnsubscribe(req));
      if (reg) {
        try {
          await reg.unregister();
        } catch {
          // The host already forgot us; a stale registration may stay.
        }
      }
      row.status = "off";
      row.note = null;
    } catch (err) {
      row.status = "on";
      row.note = err instanceof Error ? err.message : "Could not turn notifications off";
    }
    this.onChange();
  }

  /**
   * After a reload or a reconnection: a subscription this browser already
   * holds, with the permission granted, is sent to the host again so its
   * record is refreshed and the row shows on. Never asks for permission,
   * registers a worker or subscribes. A failure leaves the row as it was.
   */
  async restore(hostId: string): Promise<void> {
    const row = this.host(hostId);
    if (!row.supported || row.status === "busy" || !pushSupported()) {
      return;
    }
    if (Notification.permission !== "granted") {
      return;
    }
    const sub = await existingSubscription(hostId);
    // A tap may have started a request during the await: re-read the row.
    if (!sub || this.host(hostId).status === "busy") {
      return;
    }
    const json = sub.toJSON();
    const keys = json.keys ?? {};
    if (!json.endpoint || !keys.p256dh || !keys.auth) {
      return;
    }
    const prev = { status: row.status, note: row.note };
    row.status = "busy";
    row.note = null;
    this.onChange();
    try {
      const req = newReqId();
      await this.tellHost(
        hostId,
        "sub",
        req,
        buildPushSubscribe(req, json.endpoint, keys.p256dh, keys.auth),
      );
      row.status = "on";
      row.note = null;
    } catch {
      row.status = prev.status;
      row.note = prev.note;
    }
    this.onChange();
  }
}
