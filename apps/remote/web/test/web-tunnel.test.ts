// SPDX-License-Identifier: Apache-2.0
// The phone tunnel's frames: the list parses best-effort, the fetch
// answers assemble, and a guest may send none of them.
import { describe, expect, it } from "vitest";
import { b64encode } from "../src/crypto.js";
import { isGuestFrameAllowed } from "../src/guest-guard.js";
import {
  buildHttpCancel,
  buildHttpReq,
  buildTunnelClose,
  buildTunnelOpen,
  buildTunnelPorts,
  isTunnelFrame,
  parseHttpBody,
  parseHttpErr,
  parseHttpRes,
  parseTunnelClosed,
  parseTunnelList,
  TunnelFetcher,
} from "../src/web-tunnel.js";

describe("parseTunnelList", () => {
  it("parses the forwarded ports", () => {
    expect(parseTunnelList({ t: "tunnel_list", req: "r1", ports: [{ port: 3000, loopback: true }] })).toEqual({
      req: "r1",
      ports: [{ port: 3000, loopback: true }],
    });
  });

  it("drops malformed rows and keeps the rest", () => {
    const parsed = parseTunnelList({
      t: "tunnel_list",
      req: "r1",
      ports: [{ port: 3000 }, { port: "x" }, { port: 80, loopback: false }, null],
    });
    expect(parsed?.ports).toEqual([
      { port: 3000, loopback: false },
      { port: 80, loopback: false },
    ]);
  });

  it("rejects anything but a tunnel_list", () => {
    for (const frame of [{ t: "sessions", items: [] }, { t: "tunnel_list" }, null, "x", { t: "tunnel_list", ports: {} }]) {
      expect(parseTunnelList(frame), JSON.stringify(frame)).toBeNull();
    }
  });
});

describe("parseTunnelClosed", () => {
  it("parses the closed port", () => {
    expect(parseTunnelClosed({ t: "tunnel_closed", port: 3000 })).toEqual({ port: 3000 });
  });

  it("rejects bad ports", () => {
    for (const frame of [{ t: "tunnel_closed" }, { t: "tunnel_closed", port: 0 }, { t: "tunnel_closed", port: "x" }]) {
      expect(parseTunnelClosed(frame)).toBeNull();
    }
  });
});

describe("parseHttpRes", () => {
  it("lowercases the safe headers and drops the rest", () => {
    expect(
      parseHttpRes({ t: "http_res", id: "a", status: 200, headers: { "Content-Type": "text/html", "X-N": 1 } }),
    ).toEqual({ id: "a", status: 200, headers: { "content-type": "text/html" } });
  });

  it("rejects a missing id or status", () => {
    expect(parseHttpRes({ t: "http_res", status: 200 })).toBeNull();
    expect(parseHttpRes({ t: "http_res", id: "a" })).toBeNull();
  });
});

describe("parseHttpBody", () => {
  it("decodes the base64 piece", () => {
    const chunk = b64encode(new TextEncoder().encode("hello"));
    expect(parseHttpBody({ t: "http_body", id: "a", chunk, last: true })).toEqual({
      id: "a",
      chunk: new TextEncoder().encode("hello"),
      last: true,
    });
  });

  it("rejects a non-base64 chunk", () => {
    expect(parseHttpBody({ t: "http_body", id: "a", chunk: "!!!", last: true })).toBeNull();
  });
});

describe("parseHttpErr", () => {
  it("parses the failure code", () => {
    expect(parseHttpErr({ t: "http_err", id: "a", code: "timeout" })).toEqual({ id: "a", code: "timeout" });
  });

  it("rejects a missing code", () => {
    expect(parseHttpErr({ t: "http_err", id: "a" })).toBeNull();
  });
});

describe("tunnel builders", () => {
  it("builds the exact host frames", () => {
    expect(JSON.parse(buildTunnelPorts("r1"))).toEqual({ t: "tunnel_ports", req: "r1" });
    expect(JSON.parse(buildTunnelOpen("r1", 3000))).toEqual({ t: "tunnel_open", req: "r1", port: 3000 });
    expect(JSON.parse(buildTunnelClose("r1", 3000))).toEqual({ t: "tunnel_close", req: "r1", port: 3000 });
    expect(JSON.parse(buildHttpReq("i1", 3000, "GET", "/"))).toEqual({
      t: "http_req",
      id: "i1",
      port: 3000,
      method: "GET",
      path: "/",
      last: true,
    });
    expect(JSON.parse(buildHttpCancel("i1"))).toEqual({ t: "http_cancel", id: "i1" });
  });

  it("recognises only the tunnel frames", () => {
    for (const t of ["tunnel_ports", "tunnel_open", "tunnel_close", "http_req", "http_cancel"]) {
      expect(isTunnelFrame(JSON.stringify({ t })), t).toBe(true);
    }
    for (const raw of ['{"t":"input"}', '{"t":"tunnel_list"}', "garbage", '{"t":1}']) {
      expect(isTunnelFrame(raw), raw).toBe(false);
    }
  });
});

describe("TunnelFetcher", () => {
  function setup() {
    const sent: string[] = [];
    const fetcher = new TunnelFetcher(
      (data) => {
        sent.push(data);
        return true;
      },
      (() => {
        let next = 0;
        return () => `id-${(next += 1)}`;
      })(),
    );
    return { sent, fetcher };
  }

  it("assembles res plus body pieces into one response", async () => {
    const { sent, fetcher } = setup();
    const promise = fetcher.fetch(3000, "/");
    const id = JSON.parse(sent[0] ?? "{}").id as string;
    expect(fetcher.handleFrame({ t: "http_res", id, status: 200, headers: { "content-type": "text/html" } })).toBe(true);
    expect(fetcher.handleFrame({ t: "http_body", id, chunk: b64encode(new TextEncoder().encode("hel")), last: false })).toBe(true);
    expect(fetcher.handleFrame({ t: "http_body", id, chunk: b64encode(new TextEncoder().encode("lo")), last: true })).toBe(true);
    const response = await promise;
    expect(response.status).toBe(200);
    expect(response.headers).toEqual({ "content-type": "text/html" });
    expect(new TextDecoder().decode(response.bytes)).toBe("hello");
    expect(fetcher.inflight).toBe(0);
  });

  it("fails the fetch on http_err", async () => {
    const { sent, fetcher } = setup();
    const promise = fetcher.fetch(3000, "/missing");
    const id = JSON.parse(sent[0] ?? "{}").id as string;
    expect(fetcher.handleFrame({ t: "http_err", id, code: "not_forwarded" })).toBe(true);
    await expect(promise).rejects.toThrow("not_forwarded");
  });

  it("fails every fetch of a closed forward", async () => {
    const { fetcher } = setup();
    const first = fetcher.fetch(3000, "/a");
    const second = fetcher.fetch(3000, "/b");
    expect(fetcher.handleFrame({ t: "tunnel_closed", port: 3000 })).toBe(true);
    await expect(first).rejects.toThrow("tunnel_closed");
    await expect(second).rejects.toThrow("tunnel_closed");
    expect(fetcher.inflight).toBe(0);
  });

  it("drops frames for unknown ids without settling anything", async () => {
    const { fetcher } = setup();
    const promise = fetcher.fetch(3000, "/");
    expect(fetcher.handleFrame({ t: "http_res", id: "nope", status: 200, headers: {} })).toBe(true);
    expect(fetcher.handleFrame({ t: "http_body", id: "nope", chunk: b64encode(new Uint8Array([1])), last: true })).toBe(true);
    expect(fetcher.handleFrame({ t: "http_err", id: "nope", code: "busy" })).toBe(true);
    expect(fetcher.inflight).toBe(1);
    fetcher.cancelAll();
    // The dropped frames never settled the fetch: cancelling clears it.
    expect(fetcher.inflight).toBe(0);
    void promise.catch(() => {});
  });

  it("rejects when nothing goes out", async () => {
    const fetcher = new TunnelFetcher(() => false);
    await expect(fetcher.fetch(3000, "/")).rejects.toThrow("not connected");
  });
});

describe("the guest grant and the tunnel", () => {
  it("denies every tunnel frame to a guest", () => {
    for (const frame of [
      { t: "tunnel_ports", req: "r1" },
      { t: "tunnel_open", req: "r1", port: 3000 },
      { t: "tunnel_close", req: "r1", port: 3000 },
      { t: "http_req", id: "i1", port: 3000, method: "GET", path: "/", last: true },
      { t: "http_cancel", id: "i1" },
    ]) {
      expect(isGuestFrameAllowed(JSON.stringify(frame)), JSON.stringify(frame)).toBe(false);
    }
  });
});
