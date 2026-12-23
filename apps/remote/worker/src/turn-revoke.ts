// SPDX-License-Identifier: Apache-2.0
/**
 * Revoke one TURN credential at Cloudflare, by its identifier (the TURN
 * entry's `username`). Best effort by design: a failed or unreachable
 * revocation never blocks a sign-out or a removal, the credential simply
 * lives out its short lifetime, and the log names no identifier and never
 * the credential itself.
 */

/** The TURN key the revocation call needs; absent means nothing is revoked. */
export interface TurnRevokeEnv {
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

/** Revoke `id` at Cloudflare. Never throws. */
export async function revokeCredential(
  env: TurnRevokeEnv,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const keyId = env.TURN_KEY_ID;
  const apiToken = env.TURN_KEY_API_TOKEN;
  if (!keyId || !apiToken) {
    console.warn("remote: TURN revoke skipped; no TURN key configured");
    return;
  }
  const url =
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}` +
    `/credentials/${encodeURIComponent(id)}/revoke`;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${apiToken}` },
    });
    if (response.status !== 204) {
      console.warn("remote: TURN revoke failed");
    }
  } catch {
    console.warn("remote: TURN revoke failed");
  }
}
