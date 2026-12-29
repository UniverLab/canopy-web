// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index.js";
import { handleProbeWs } from "../src/probe.js";
import type { RoomNamespace, RoomStub } from "../src/ws.js";
import { FakeAssets } from "./fakes.js";

const ORIGIN = "https://remote.univerlab.org";

class FakeNamespace implements RoomNamespace {
  idFromName(name: string): unknown {
    void name;
    return "room";
  }

  get(id: unknown): RoomStub {
    void id;
    return {
      fetch: (): Promise<Response> => Promise.resolve(new Response("forwarded")),
    };
  }
}

const env: Env = {
  USER_ROOM: new FakeNamespace(),
  ASSETS: new FakeAssets(),
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  SESSION_SECRET: "test-session-secret-that-is-long-enough",
  TURN_KEY_ID: "turn-key-id",
  TURN_KEY_API_TOKEN: "turn-api-token",
};

/** A real client socket, narrowed to what the tests drive. */
interface TestClient {
  accept(): void;
  send(message: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void, options?: { once?: boolean }): void;
}

function clientOf(response: Response): TestClient {
  const client = (response as unknown as { webSocket?: TestClient }).webSocket;
  if (!client) {
    throw new Error("expected a 101 carrying a client socket");
  }
  return client;
}

function nextClose(client: TestClient): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    client.addEventListener(
      "close",
      (event) => {
        const close = event as unknown as { code: number; reason: string };
        resolve({ code: close.code, reason: close.reason });
      },
      { once: true },
    );
  });
}

/** An upgrade request carrying exactly the given headers: no Origin or cookie unless named. */
function probeRequest(headers: Record<string, string> = { upgrade: "websocket" }): Request {
  return new Request(new URL("/ws/probe", ORIGIN), { headers: new Headers(headers) });
}

/** Upgrade, accept, and collect every text frame the probe sends. */
function connected(): { client: TestClient; messages: string[] } {
  const client = clientOf(handleProbeWs(probeRequest()));
  const messages: string[] = [];
  client.addEventListener("message", (event) => {
    messages.push(String((event as unknown as { data: unknown }).data));
  });
  client.accept();
  return { client, messages };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /ws/probe", () => {
  it("answers 426 without the upgrade header", async () => {
    const response = await worker.fetch(probeRequest({}), env);
    expect(response.status).toBe(426);
    expect(await response.json()).toEqual({ error: "upgrade_required" });
  });

  it("needs no Origin or cookie to upgrade", async () => {
    const response = await worker.fetch(probeRequest(), env);
    expect(response.status).toBe(101);
    expect(clientOf(response)).toBeDefined();
  });

  it("answers 405 to POST", async () => {
    const response = await worker.fetch(
      new Request(new URL("/ws/probe", ORIGIN), {
        method: "POST",
        headers: new Headers({ upgrade: "websocket" }),
      }),
      env,
    );
    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "method_not_allowed" });
  });
});

describe("the probe socket", () => {
  it("ticks 1 to 6 every five seconds, then closes 1000 done", async () => {
    vi.useFakeTimers();
    const { client, messages } = connected();
    const closed = nextClose(client);
    for (let n = 1; n <= 6; n += 1) {
      await vi.advanceTimersByTimeAsync(5000);
      expect(messages).toHaveLength(n);
      expect(JSON.parse(messages[n - 1] as string)).toEqual({ t: "tick", n });
    }
    expect(await closed).toEqual({ code: 1000, reason: "done" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores frames the client sends", async () => {
    vi.useFakeTimers();
    const { client, messages } = connected();
    const closed = nextClose(client);
    client.send(JSON.stringify({ t: "hello" }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(messages).toEqual([JSON.stringify({ t: "tick", n: 1 })]);
    await vi.advanceTimersByTimeAsync(25000);
    expect(messages).toHaveLength(6);
    expect(await closed).toEqual({ code: 1000, reason: "done" });
  });

  it("leaves no timer after a client close", async () => {
    vi.useFakeTimers();
    const { client } = connected();
    expect(vi.getTimerCount()).toBe(6);
    client.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
