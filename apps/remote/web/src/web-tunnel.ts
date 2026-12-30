// SPDX-License-Identifier: Apache-2.0
// The phone tunnel's frames: the owner-only ports list, the forwards and
// the HTTP fetch through them. Pure module: no DOM, no network. The host
// contract lives in harness-canopy (docs/cli-reference.md "phone tunnel"):
// `tunnel_ports{req}` answers `tunnel_list{req,ports}`, `tunnel_open` and
// `tunnel_close` answer the updated list, and `http_req{id,...}` answers
// `http_res{id,status,headers}` plus `http_body{id,chunk,last}` pieces.
// Payload bytes are base64 on the wire, like every other frame.

import { b64decode } from "./crypto.js";
import { newReqId } from "./protocol.js";

/** One forwarded host-local port, as `tunnel_list` carries it. */
export interface TunnelPort {
  port: number;
  /** True when the forward listens on 127.0.0.1. */
  loopback: boolean;
}

/** A finished tunnel fetch: status, safe headers and the raw body. */
export interface TunnelResponse {
  status: number;
  headers: Record<string, string>;
  bytes: Uint8Array;
}

/** The one fetch's method: the tunnel reaches nothing but GET, HEAD, POST. */
export type TunnelMethod = "GET" | "HEAD" | "POST";

function isRecord(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === "object" && frame !== null;
}

function frameType(frame: unknown): string | null {
  if (!isRecord(frame) || typeof frame.t !== "string") {
    return null;
  }
  return frame.t;
}

function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function parsePortItem(item: unknown): TunnelPort | null {
  if (!isRecord(item) || !isPort(item.port)) {
    return null;
  }
  return { port: item.port, loopback: item.loopback === true };
}

/** `tunnel_list{req,ports}`: malformed rows drop like a catalog frame's. */
export function parseTunnelList(frame: unknown): { req: string | null; ports: TunnelPort[] } | null {
  if (frameType(frame) !== "tunnel_list" || !isRecord(frame) || !Array.isArray(frame.ports)) {
    return null;
  }
  const ports: TunnelPort[] = [];
  for (const item of frame.ports) {
    const parsed = parsePortItem(item);
    if (parsed) {
      ports.push(parsed);
    }
  }
  return { req: typeof frame.req === "string" ? frame.req : null, ports };
}

/** `tunnel_closed{port}`: the forward is gone (closed, idle or refused). */
export function parseTunnelClosed(frame: unknown): { port: number } | null {
  if (frameType(frame) !== "tunnel_closed" || !isRecord(frame) || !isPort(frame.port)) {
    return null;
  }
  return { port: frame.port };
}

function parseId(frame: Record<string, unknown>): string | null {
  return typeof frame.id === "string" && frame.id !== "" ? frame.id : null;
}

/** `http_res{id,status,headers}`: the head of one fetch's answer. */
export function parseHttpRes(
  frame: unknown,
): { id: string; status: number; headers: Record<string, string> } | null {
  if (frameType(frame) !== "http_res" || !isRecord(frame)) {
    return null;
  }
  const id = parseId(frame);
  if (id === null || typeof frame.status !== "number" || !Number.isInteger(frame.status)) {
    return null;
  }
  const headers: Record<string, string> = {};
  if (isRecord(frame.headers)) {
    for (const [key, value] of Object.entries(frame.headers)) {
      if (typeof value === "string") {
        headers[key.toLowerCase()] = value;
      }
    }
  }
  return { id, status: frame.status, headers };
}

function b64Bytes(data: string): Uint8Array | null {
  if (typeof data !== "string" || data.length % 4 !== 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    return null;
  }
  try {
    return b64decode(data);
  } catch {
    return null;
  }
}

/** `http_body{id,chunk,last}`: one base64 piece of the fetch's body. */
export function parseHttpBody(
  frame: unknown,
): { id: string; chunk: Uint8Array; last: boolean } | null {
  if (frameType(frame) !== "http_body" || !isRecord(frame)) {
    return null;
  }
  const id = parseId(frame);
  if (id === null) {
    return null;
  }
  const chunk = b64Bytes(frame.chunk as string);
  if (!chunk) {
    return null;
  }
  return { id, chunk, last: frame.last === true };
}

/** `http_err{id,code}`: not_forwarded, bad_method, too_large, busy, timeout. */
export function parseHttpErr(frame: unknown): { id: string; code: string } | null {
  if (frameType(frame) !== "http_err" || !isRecord(frame)) {
    return null;
  }
  const id = parseId(frame);
  if (id === null || typeof frame.code !== "string" || frame.code === "") {
    return null;
  }
  return { id, code: frame.code };
}

/** Ask for the forwarded ports. The host answers `tunnel_list`. */
export function buildTunnelPorts(req: string): string {
  return JSON.stringify({ t: "tunnel_ports", req });
}

/** Forward one host-local port. The host answers the updated list. */
export function buildTunnelOpen(req: string, port: number): string {
  return JSON.stringify({ t: "tunnel_open", req, port });
}

/** Drop one forward. The host answers the list plus `tunnel_closed`. */
export function buildTunnelClose(req: string, port: number): string {
  return JSON.stringify({ t: "tunnel_close", req, port });
}

/** Fetch one path through a forward. The body arrives in later frames. */
export function buildHttpReq(id: string, port: number, method: TunnelMethod, path: string): string {
  return JSON.stringify({ t: "http_req", id, port, method, path, last: true });
}

/** Close one fetch's socket. The host answers `http_err{id,cancelled}`. */
export function buildHttpCancel(id: string): string {
  return JSON.stringify({ t: "http_cancel", id });
}

interface PendingFetch {
  port: number;
  status: number | null;
  headers: Record<string, string>;
  chunks: Uint8Array[];
  size: number;
  resolve: (response: TunnelResponse) => void;
  reject: (error: Error) => void;
}

// The host caps a fetch body at 64 KiB; past it the fetch fails rather
// than growing the remote without bound.
const MAX_BODY_BYTES = 64 * 1024;

/**
 * One fetch over the tunnel: sends `http_req`, assembles `http_res` plus
 * its `http_body` pieces, and settles when the last piece (or an
 * `http_err`, or the forward's `tunnel_closed`) lands. Unknown ids drop,
 * like every out-of-order frame on the channel.
 */
export class TunnelFetcher {
  private readonly pending = new Map<string, PendingFetch>();

  constructor(
    private readonly send: (data: string) => boolean,
    private readonly makeId: () => string = newReqId,
  ) {}

  /** Fetches in flight, for the screen's close-all. */
  get inflight(): number {
    return this.pending.size;
  }

  fetch(port: number, path: string, method: TunnelMethod = "GET"): Promise<TunnelResponse> {
    const id = this.makeId();
    const promise = new Promise<TunnelResponse>((resolve, reject) => {
      this.pending.set(id, { port, status: null, headers: {}, chunks: [], size: 0, resolve, reject });
    });
    if (!this.send(buildHttpReq(id, port, method, path))) {
      this.pending.delete(id);
      return Promise.reject(new Error("not connected"));
    }
    return promise;
  }

  /** Drop one fetch: the host closes its socket on `http_cancel`. */
  cancel(id: string): void {
    if (this.pending.delete(id)) {
      this.send(buildHttpCancel(id));
    }
  }

  /** Drop every fetch without telling the host: the screen is closing. */
  cancelAll(): void {
    this.pending.clear();
  }

  /**
   * One fetch-scoped inbound frame: true when it was an `http_res`,
   * `http_body`, `http_err` or `tunnel_closed` (consumed, or answered
   * nothing pending). The list and the plain `error{req}` answers to the
   * ports/open/close round-trips belong to the screen, not the fetch.
   */
  handleFrame(frame: unknown): boolean {
    const res = parseHttpRes(frame);
    if (res) {
      const fetch = this.pending.get(res.id);
      if (!fetch) {
        return true;
      }
      fetch.status = res.status;
      fetch.headers = res.headers;
      return true;
    }
    const body = parseHttpBody(frame);
    if (body) {
      const fetch = this.pending.get(body.id);
      if (!fetch) {
        return true;
      }
      fetch.size += body.chunk.length;
      if (fetch.size > MAX_BODY_BYTES) {
        this.pending.delete(body.id);
        this.send(buildHttpCancel(body.id));
        fetch.reject(new Error("too_large"));
        return true;
      }
      fetch.chunks.push(body.chunk);
      if (body.last) {
        this.pending.delete(body.id);
        const total = fetch.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of fetch.chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        fetch.resolve({ status: fetch.status ?? 0, headers: fetch.headers, bytes });
      }
      return true;
    }
    const err = parseHttpErr(frame);
    if (err) {
      const fetch = this.pending.get(err.id);
      if (!fetch) {
        return true;
      }
      this.pending.delete(err.id);
      fetch.reject(new Error(err.code));
      return true;
    }
    const closed = parseTunnelClosed(frame);
    if (closed) {
      for (const [id, fetch] of [...this.pending]) {
        if (fetch.port === closed.port) {
          this.pending.delete(id);
          fetch.reject(new Error("tunnel_closed"));
        }
      }
      return true;
    }
    return false;
  }
}

/** True when the raw outbound frame belongs to the phone tunnel. */
export function isTunnelFrame(data: string): boolean {
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return false;
  }
  if (!isRecord(frame) || typeof frame.t !== "string") {
    return false;
  }
  return (
    frame.t === "tunnel_ports" ||
    frame.t === "tunnel_open" ||
    frame.t === "tunnel_close" ||
    frame.t === "http_req" ||
    frame.t === "http_cancel"
  );
}
