// SPDX-License-Identifier: Apache-2.0
// Relay WebSocket client: JSON envelopes {to, body} out, {from, body} in,
// over wss://<origin>/ws/device.

export interface RelayFrame {
  from: string;
  body: unknown;
}

export interface OnlineHost {
  host_id: string;
  label: string;
  /**
   * Present only when the host's sign-in expired: `needs_login`. Older
   * relays never send it; anything else is dropped on parse.
   */
  state?: string;
}

export type WebSocketFactory = (url: string) => WebSocket;

/**
 * The relay closes a device socket with this code when the session behind
 * it is gone (signed out or expired); the page signs out instead of
 * retrying. A failed upgrade answers 401 where the socket only sees an
 * error, so that half is detected through /auth/me.
 */
export const SESSION_EXPIRED_CLOSE_CODE = 4401;

/**
 * How long a socket may stay neither open nor closed before it is declared
 * dead. Without this a suspended phone radio hangs connect() forever: the
 * keepalive sees `connecting` and never retries, and the connection manager
 * sits in "attempting" past every unlock.
 */
export const OPEN_TIMEOUT_MS = 10000;

export function defaultRelayUrl(): string {
  const { protocol, host } = globalThis.location;
  return `${protocol === "https:" ? "wss:" : "ws:"}//${host}/ws/device`;
}

/** The user-facing message for a relay close code. */
export function relayCloseMessage(code: number): string {
  if (code === 4000) {
    return "Replaced by a newer connection";
  }
  if (code === 4003) {
    return "access revoked";
  }
  if (code === 4008) {
    return "Too many devices connected";
  }
  if (code === 4009) {
    return "Too many attempts, try again later";
  }
  if (code === SESSION_EXPIRED_CLOSE_CODE) {
    return "Session expired";
  }
  if (code === 1013) {
    return "Relay is busy, try again";
  }
  return "Could not reach the relay";
}

function parseFrame(data: unknown): RelayFrame | null {
  if (typeof data !== "string") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.from !== "string" || !("body" in record)) {
    return null;
  }
  return { from: record.from, body: record.body };
}

// The relay's {t:"hosts", items} notice listing online hosts.
export function parseHostsList(body: unknown): OnlineHost[] | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (record.t !== "hosts" || !Array.isArray(record.items)) {
    return null;
  }
  const items: OnlineHost[] = [];
  for (const item of record.items) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const row = item as Record<string, unknown>;
    if (typeof row.host_id === "string" && typeof row.label === "string") {
      // Unknown or older relays send no state; only `needs_login` is
      // kept, so a future or bogus value never changes the page.
      if (row.state === "needs_login") {
        items.push({ host_id: row.host_id, label: row.label, state: "needs_login" });
      } else {
        items.push({ host_id: row.host_id, label: row.label });
      }
    }
  }
  return items;
}

export class RelaySocket {
  private ws: WebSocket | null = null;
  private pending: Promise<void> | null = null;
  private readonly frameHandlers = new Set<(frame: RelayFrame) => void>();
  private readonly closeHandlers = new Set<(ev: CloseEvent) => void>();

  constructor(
    private readonly url: string,
    private readonly createWs: WebSocketFactory = (openUrl) => new WebSocket(openUrl),
  ) {}

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  /** True while an open is in flight: connected is still false then. */
  get connecting(): boolean {
    return this.pending !== null;
  }

  onFrame(handler: (frame: RelayFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => {
      this.frameHandlers.delete(handler);
    };
  }

  onClose(handler: (ev: CloseEvent) => void): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  // Idempotent: resolves at once when already open, joins a pending attempt.
  // A socket that neither opens nor closes (a suspended phone radio) must
  // not hang forever: the timeout closes it and rejects, so the caller's
  // backoff path runs instead of deadlocking on "connecting".
  connect(): Promise<void> {
    if (this.connected) {
      return Promise.resolve();
    }
    if (this.pending) {
      return this.pending;
    }
    this.pending = new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = this.createWs(this.url);
      this.ws = ws;
      const settle = (fn: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        settle(() => {
          try {
            ws.close();
          } catch {
            // Already gone; the close handler below still runs.
          }
          reject(new Error("Could not reach the relay"));
        });
      }, OPEN_TIMEOUT_MS);
      ws.onopen = () => {
        settle(() => resolve());
      };
      // An error never settles: the close that always follows it carries
      // the code the failure message is mapped from.
      ws.onerror = () => {
        // Settled by the close below.
      };
      ws.onclose = (ev) => {
        if (this.ws === ws) {
          this.ws = null;
        }
        settle(() => reject(new Error(relayCloseMessage(ev.code))));
        for (const handler of this.closeHandlers) {
          handler(ev);
        }
      };
      ws.onmessage = (ev: MessageEvent) => {
        const frame = parseFrame(ev.data);
        if (frame) {
          for (const handler of this.frameHandlers) {
            handler(frame);
          }
        }
      };
    }).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  send(to: string, body: unknown): void {
    if (!this.connected || !this.ws) {
      throw new Error("Relay is not connected");
    }
    this.ws.send(JSON.stringify({ to, body }));
  }

  trySend(to: string, body: unknown): boolean {
    try {
      this.send(to, body);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }
}
