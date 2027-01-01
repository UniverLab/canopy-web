// SPDX-License-Identifier: Apache-2.0
// Test-only tunnel host: forwarded ports and one local page whose CSS,
// image and script all hang off absolute paths, answered the way the
// real host answers tunnel_ports/tunnel_open/http_req. Driven directly
// by the tunnel tests (the production fake host stays untouched).

import { b64encode } from "./crypto.js";

/** The forwarded port the fixture serves. */
export const FAKE_TUNNEL_PORT = 3000;

const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The fixture page: every asset hangs off an absolute path. */
export const FAKE_TUNNEL_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>local page</title>
<link rel="stylesheet" href="/style.css">
<script src="/app.js"></script>
</head>
<body>
<h1>from the tunnel</h1>
<img src="/img.png" alt="pixel">
<img src="/photo.png" srcset="/photo.png 1x, /photo-2x.png 2x" alt="photo">
<div style="background:url(/bg.png)">tinted</div>
<a href="/about">about</a>
</body>
</html>`;

export const FAKE_TUNNEL_ABOUT = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>about</title></head>
<body>
<h1>about the tunnel</h1>
<a href="/">home</a>
</body>
</html>`;

export const FAKE_TUNNEL_CSS = `body{color:red;background:url(/bg.png)}`;

export const FAKE_TUNNEL_JS = `document.title="tunneled";`;

const FAKE_IMG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

interface FakePage {
  status: number;
  contentType: string;
  bytes: Uint8Array;
}

function pages(): Map<string, FakePage> {
  return new Map([
    ["/", { status: 200, contentType: "text/html; charset=utf-8", bytes: textBytes(FAKE_TUNNEL_PAGE) }],
    ["/about", { status: 200, contentType: "text/html; charset=utf-8", bytes: textBytes(FAKE_TUNNEL_ABOUT) }],
    ["/style.css", { status: 200, contentType: "text/css", bytes: textBytes(FAKE_TUNNEL_CSS) }],
    ["/app.js", { status: 200, contentType: "text/javascript", bytes: textBytes(FAKE_TUNNEL_JS) }],
    ["/img.png", { status: 200, contentType: "image/png", bytes: FAKE_IMG }],
    ["/photo.png", { status: 200, contentType: "image/png", bytes: FAKE_IMG }],
    ["/photo-2x.png", { status: 200, contentType: "image/png", bytes: FAKE_IMG }],
    ["/bg.png", { status: 200, contentType: "image/png", bytes: FAKE_IMG }],
  ]);
}

function isRecord(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === "object" && frame !== null;
}

export type FakeTunnelHost = ReturnType<typeof createFakeTunnel>;

/**
 * ?tunneled=1 answers the session's tunnel_ports like a host with a
 * forwarded port, so the Web tab shows. Off by default: the smoke
 * session forwards nothing and the tab stays hidden.
 */
export function createTunnelFromParams(
  deliver: (frame: unknown) => void,
  params: URLSearchParams,
): FakeTunnelHost | null {
  return params.get("tunneled") === "1" ? createFakeTunnel(deliver) : null;
}

/** Route the session tunnel screen's send at the fake tunnel host. */
export function sendToTunnel(tunnel: FakeTunnelHost | null, data: string): boolean {
  if (tunnel === null) {
    return false;
  }
  try {
    return tunnel.handle(JSON.parse(data) as unknown);
  } catch {
    return false;
  }
}

/** A fake tunnel host answering into `deliver`, like the real host. */
export function createFakeTunnel(deliver: (frame: unknown) => void): {
  handle: (frame: unknown) => boolean;
  forwarded: () => number[];
} {
  const known = pages();
  const forwarded = new Set<number>([FAKE_TUNNEL_PORT]);

  const list = (req: string): void => {
    deliver({
      t: "tunnel_list",
      req,
      ports: [...forwarded].map((port) => ({ port, loopback: true })),
    });
  };

  return {
    forwarded: () => [...forwarded],
    handle: (frame: unknown): boolean => {
      if (!isRecord(frame) || typeof frame.t !== "string") {
        return false;
      }
      if (frame.t === "tunnel_ports" && typeof frame.req === "string") {
        list(frame.req);
        return true;
      }
      if (frame.t === "tunnel_open" && typeof frame.req === "string") {
        const port = frame.port;
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535) {
          deliver({ t: "error", req: frame.req, code: "invalid_port", message: "bad port" });
          return true;
        }
        if (!known.has("/") || port !== FAKE_TUNNEL_PORT) {
          deliver({ t: "error", req: frame.req, code: "unreachable", message: "nothing listens" });
          return true;
        }
        forwarded.add(port);
        list(frame.req);
        return true;
      }
      if (frame.t === "tunnel_close" && typeof frame.req === "string") {
        const port = frame.port;
        if (typeof port === "number") {
          forwarded.delete(port);
          deliver({ t: "tunnel_closed", port });
        }
        list(frame.req);
        return true;
      }
      if (frame.t === "http_req" && typeof frame.id === "string") {
        const id = frame.id;
        const port = frame.port;
        if (typeof port !== "number" || !forwarded.has(port)) {
          deliver({ t: "http_err", id, code: "not_forwarded" });
          return true;
        }
        if (frame.method !== "GET" && frame.method !== "HEAD" && frame.method !== "POST") {
          deliver({ t: "http_err", id, code: "bad_method" });
          return true;
        }
        const page = known.get(typeof frame.path === "string" ? frame.path : "");
        const status = page?.status ?? 404;
        const bytes = page?.bytes ?? textBytes("no such page");
        const contentType = page?.contentType ?? "text/plain";
        deliver({ t: "http_res", id, status, headers: { "content-type": contentType } });
        // Two pieces, like the host's 12 KiB splits, so the tests prove
        // the assembler joins them.
        const half = Math.max(1, Math.floor(bytes.length / 2));
        deliver({ t: "http_body", id, chunk: b64encode(bytes.slice(0, half)), last: false });
        deliver({ t: "http_body", id, chunk: b64encode(bytes.slice(half)), last: true });
        return true;
      }
      return false;
    },
  };
}
