// SPDX-License-Identifier: Apache-2.0
// Owner notifications share the device `d:` address space with guests, so
// only the relay can tell them apart: the host never filters. A notify
// addressed to a guest connection dies in route(), silently.

/** True when the frame body is an owner notification (`t === "notify"`). */
export function isNotifyFrame(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { t?: unknown }).t === "notify";
}
