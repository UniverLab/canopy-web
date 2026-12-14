// SPDX-License-Identifier: Apache-2.0
// The guest offer the page sends the host: the device SPKI as the offer
// key, a device-key signature over the offer text, and — while the tab
// still holds its unspent binding secret — an HMAC binding that key to
// the invite. The secret never leaves the browser except inside the MAC;
// the relay only ever sees the door part of the code.

import { b64encode, subtle, utf8, view } from "./crypto.js";
import type { DeviceKey } from "./crypto.js";

/** What buildGuestOffer needs: the host, the guest and the handshake. */
export interface GuestOfferInput {
  hostId: string;
  login: string;
  uid: number;
  ts: string;
  sdp: string;
  device: DeviceKey;
  /** The canonical binding secret, or null once spent or never issued. */
  secret: string | null;
}

/** The offer body, exactly as the host's guest path verifies it. */
export interface GuestOfferBody {
  t: "offer";
  ts: string;
  sdp: string;
  pubkey: string;
  sig: string;
  bind?: string;
}

function commonLines(hostId: string, login: string, uid: number, ts: string, sdp: string): string {
  return `${hostId}\n${login.toLowerCase()}\n${uid}\n${ts}\n${sdp}`;
}

/** The signed offer text: the host's normalize_login lowercases first. */
export function guestOfferText(
  hostId: string,
  login: string,
  uid: number,
  ts: string,
  sdp: string,
): string {
  return `canopy-remote/v1/guest-offer\n${commonLines(hostId, login, uid, ts, sdp)}`;
}

/** The bound lines the HMAC covers, joined by `\n` with no trailing one. */
export function guestBindText(
  hostId: string,
  login: string,
  uid: number,
  ts: string,
  sdp: string,
  pubkey: string,
): string {
  return `canopy-guest-bind-v1\n${commonLines(hostId, login, uid, ts, sdp)}\n${pubkey}`;
}

/**
 * The base64 HMAC-SHA256 binding proof, keyed by the UTF-8 bytes of the
 * canonical secret. WebCrypto only; no new dependency.
 */
export async function macGuestBind(
  secret: string,
  hostId: string,
  login: string,
  uid: number,
  ts: string,
  sdp: string,
  pubkey: string,
): Promise<string> {
  const key = await subtle().importKey(
    "raw",
    view(utf8(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await subtle().sign("HMAC", key, view(utf8(guestBindText(hostId, login, uid, ts, sdp, pubkey))));
  return b64encode(new Uint8Array(mac));
}

/**
 * Build the offer body the host verifies: the device SPKI as `pubkey`,
 * the P1363 ECDSA P-256/SHA-256 signature over the offer text as `sig`,
 * and the binding MAC as `bind` only while the tab holds a secret.
 */
export async function buildGuestOffer(input: GuestOfferInput): Promise<GuestOfferBody> {
  const { hostId, login, uid, ts, sdp, device, secret } = input;
  const pubkey = device.spkiB64;
  const raw = await subtle().sign(
    { name: "ECDSA", hash: "SHA-256" },
    device.privateKey,
    view(utf8(guestOfferText(hostId, login, uid, ts, sdp))),
  );
  const sig = b64encode(new Uint8Array(raw));
  if (secret === null) {
    return { t: "offer", ts, sdp, pubkey, sig };
  }
  const bind = await macGuestBind(secret, hostId, login, uid, ts, sdp, pubkey);
  return { t: "offer", ts, sdp, pubkey, sig, bind };
}
