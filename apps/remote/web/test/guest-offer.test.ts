// SPDX-License-Identifier: Apache-2.0
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateDeviceKey, importSpkiVerifyKey } from "../src/crypto.js";
import { guestRelayUrl } from "../src/guest.js";
import {
  NEW_INVITE_MESSAGE,
  SECRET_SYMBOLS,
  formatInvite,
  parseInvite,
} from "../src/guest-invite.js";
import { buildGuestOffer, guestBindText, guestOfferText } from "../src/guest-offer.js";

const DOOR = "CNR-7K3Q-HM9P-2XAB-CDEF";
const SECRET = "K7Q3HM9P2XACDEFGHJKMNPQRST";
const DOTTED = `${DOOR}.${SECRET}`;
const HOST_ID = "76805a63a6980c18";
const LOGIN = "OctoCat";
const UID = 1001;
const TS = "1793100000";
const SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n";
// The fixed worked example: these fields with this secret bind to exactly
// this base64, computed with an independent HMAC (node:crypto).
const EXAMPLE_PUBKEY = "dGVzdC1zcGtp";
const EXAMPLE_BIND = "4zEWFsfCmyBx7rMAzbnvKgbK2dteYcTuACOjcAcKcm4=";

function exampleBind(secret: string): string {
  return createHmac("sha256", secret)
    .update(
      ["canopy-guest-bind-v1", HOST_ID, LOGIN.toLowerCase(), String(UID), TS, SDP, EXAMPLE_PUBKEY].join(
        "\n",
      ),
      "utf8",
    )
    .digest("base64");
}

describe("parseInvite", () => {
  it("splits a dotted invite into door and secret", () => {
    expect(parseInvite(DOTTED)).toEqual({ door: DOOR, secret: SECRET });
  });

  it("accepts a bare door part with a null secret", () => {
    expect(parseInvite(DOOR)).toEqual({ door: DOOR, secret: null });
  });

  it("canonicalises both halves: case, spaces, dashes and confusables", () => {
    expect(parseInvite(`cnr 7k3q-hm9p 2xab cdef.${SECRET.toLowerCase()}`)).toEqual({
      door: DOOR,
      secret: SECRET,
    });
    // I and L read as 1, O as 0, and dashes/spaces in the secret drop out.
    const secret = `iiiilllloooo${"A".repeat(14)}`;
    expect(secret).toHaveLength(SECRET_SYMBOLS);
    const parsed = parseInvite(`${DOOR}.${secret}`);
    expect(parsed).toEqual({ door: DOOR, secret: `111111110000${"A".repeat(14)}` });
    const dashedSecret = "k7q3-hm9p 2xac-defg hjkm-npqr st";
    expect(parseInvite(`${DOOR}.${dashedSecret}`)).toEqual({ door: DOOR, secret: SECRET });
  });

  it("rejects mistyped halves", () => {
    for (const bad of [
      "",
      "octocat",
      "CNR-7K3Q",
      `${DOOR}.`,
      `.${SECRET}`,
      `${DOOR}.short`,
      `${DOOR}.${"A".repeat(27)}`,
      `CNR-7K3Q-HM9P-2XAB-CDEU.${SECRET}`,
      `${DOOR}.${SECRET}UY`,
      `${DOOR}.${SECRET}.${SECRET}`,
      ".",
    ]) {
      expect(parseInvite(bad), bad).toBeNull();
    }
  });

  it("round-trips through the stored form", () => {
    const parsed = parseInvite(` 7k3q hm9p 2xab cdef . ${SECRET.toLowerCase()} `);
    expect(parsed).not.toBeNull();
    expect(formatInvite(parsed as { door: string; secret: string | null })).toBe(DOTTED);
  });

  it("names the new-invite message for a secret-less invite", () => {
    expect(NEW_INVITE_MESSAGE).toContain("new invite");
    expect(parseInvite(DOOR)?.secret).toBeNull();
  });
});

describe("guestRelayUrl", () => {
  it("carries the door part only", () => {
    const url = guestRelayUrl(1001, DOOR);
    expect(new URL(url).searchParams.get("invite")).toBe(DOOR);
    expect(url).not.toContain(SECRET);
    expect(url).not.toContain(SECRET.toLowerCase());
  });

  it("never carries a secret even when handed the stored form or a dotted invite", () => {
    const parsed = parseInvite(DOTTED);
    expect(parsed).not.toBeNull();
    const url = guestRelayUrl(1001, (parsed as { door: string }).door);
    expect(url).not.toContain(SECRET);
    const fromDotted = guestRelayUrl(1001, DOTTED);
    expect(new URL(fromDotted).searchParams.get("invite")).toBe(DOOR);
    expect(fromDotted).not.toContain(SECRET);
    expect(fromDotted).not.toContain(SECRET.toLowerCase());
    const fromBadDotted = guestRelayUrl(1001, `${DOOR}.badsecret`);
    expect(new URL(fromBadDotted).searchParams.get("invite")).toBe(DOOR);
    expect(fromBadDotted).not.toContain("badsecret");
  });
});

describe("buildGuestOffer", () => {
  it("matches the fixed worked example's binding MAC", async () => {
    // The test's own HMAC agrees with the hardcoded expectation first:
    // the oracle is independent of the module under test.
    expect(exampleBind(SECRET)).toBe(EXAMPLE_BIND);
    const device = await generateDeviceKey();
    const offer = await buildGuestOffer({
      hostId: HOST_ID,
      login: LOGIN,
      uid: UID,
      ts: TS,
      sdp: SDP,
      device: { ...device, spkiB64: EXAMPLE_PUBKEY },
      secret: SECRET,
    });
    expect(offer).toEqual({ t: "offer", ts: TS, sdp: SDP, pubkey: EXAMPLE_PUBKEY, sig: offer.sig, bind: EXAMPLE_BIND });
  });

  it("signs the documented offer text with the device key", async () => {
    const device = await generateDeviceKey();
    const offer = await buildGuestOffer({
      hostId: HOST_ID,
      login: LOGIN,
      uid: UID,
      ts: TS,
      sdp: SDP,
      device,
      secret: SECRET,
    });
    expect(offer.pubkey).toBe(device.spkiB64);
    expect(typeof offer.bind).toBe("string");
    // Independent verification: the raw key over the documented text,
    // constructed without calling guestOfferText from the module under test.
    const expectedOfferText = ["canopy-remote/v1/guest-offer", HOST_ID, "octocat", String(UID), TS, SDP].join(
      "\n",
    );
    const key = await importSpkiVerifyKey(device.spki);
    const bytes = Uint8Array.from(atob(offer.sig), (c) => c.charCodeAt(0));
    const valid = await globalThis.crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      bytes,
      new TextEncoder().encode(expectedOfferText),
    );
    expect(valid).toBe(true);
    // The login is lowercased like the host's normalize_login.
    expect(guestOfferText(HOST_ID, LOGIN, UID, TS, SDP)).toBe(expectedOfferText);
    expect(guestBindText(HOST_ID, LOGIN, UID, TS, SDP, device.spkiB64)).toContain("\noctocat\n");
  });

  it("omits bind once the secret is spent", async () => {
    const device = await generateDeviceKey();
    const offer = await buildGuestOffer({
      hostId: HOST_ID,
      login: LOGIN,
      uid: UID,
      ts: TS,
      sdp: SDP,
      device,
      secret: null,
    });
    expect("bind" in offer).toBe(false);
    expect(offer).toEqual({
      t: "offer",
      ts: TS,
      sdp: SDP,
      pubkey: device.spkiB64,
      sig: offer.sig,
    });
  });
});
