// SPDX-License-Identifier: Apache-2.0
// Service Worker precache and fetch routing: verifies offline-sw.js
// precaches only the minimal app shell, built chunks, self-hosted fonts,
// tactile hive assets, and manifest/icons while excluding /api/*, /auth/*,
// /ws/*, /mcp, and /home/*.webp scenes and keeping API/auth/WS network-only.

import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

interface SwHarness {
  addedUrls: string[];
  cachedUrls: string[];
  emitInstall: () => Promise<void>;
  emitFetch: (url: string, method?: string, mode?: string) => Promise<{
    responded: boolean;
    response?: { status: number; text: () => Promise<string> };
  }>;
}

function loadSwHarness(indexHtml: string, offlineNetwork = false): SwHarness {
  const swPath = path.resolve(import.meta.dirname, "../public/offline-sw.js");
  const code = readFileSync(swPath, "utf8");

  const store = new Map<string, { status: number; type: string; body: string; text: () => Promise<string>; clone: () => unknown }>();
  const addedUrls: string[] = [];
  const cachedUrls: string[] = [];
  const listeners = new Map<string, (ev: unknown) => void>();

  const makeResponse = (body: string, status = 200, type = "basic") => {
    const res = {
      status,
      type,
      body,
      text: async () => body,
      clone: () => makeResponse(body, status, type),
    };
    return res;
  };

  const cacheObj = {
    addAll: async (urls: string[]) => {
      for (const u of urls) {
        addedUrls.push(u);
        const body = u === "/index.html" || u === "/" ? indexHtml : `asset:${u}`;
        store.set(u, makeResponse(body));
      }
    },
    match: async (req: string | { url: string }) => {
      const raw = typeof req === "string" ? req : req.url;
      const pathname = new URL(raw, "https://remote.univerlab.org").pathname;
      return store.get(pathname);
    },
    put: async (req: { url: string }, res: { status: number; type: string; body: string; text: () => Promise<string>; clone: () => unknown }) => {
      const pathname = new URL(req.url, "https://remote.univerlab.org").pathname;
      cachedUrls.push(pathname);
      store.set(pathname, res);
    },
  };

  const sandbox = {
    URL,
    Response: class MockResponse {
      status: number;
      body: string;
      constructor(body: string, init?: { status?: number }) {
        this.body = body;
        this.status = init?.status ?? 200;
      }
      async text() {
        return this.body;
      }
    },
    caches: {
      open: async () => cacheObj,
      keys: async () => ["canopy-offline-v1"],
      delete: async () => true,
    },
    fetch: async (req: string | { url: string }) => {
      if (offlineNetwork) {
        throw new Error("net::ERR_INTERNET_DISCONNECTED");
      }
      const raw = typeof req === "string" ? req : req.url;
      const pathname = new URL(raw, "https://remote.univerlab.org").pathname;
      return makeResponse(`live:${pathname}`);
    },
    self: {
      location: { origin: "https://remote.univerlab.org" },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
      addEventListener: (type: string, handler: (ev: unknown) => void) => {
        listeners.set(type, handler);
      },
    },
  };

  vm.runInNewContext(code, sandbox);

  return {
    addedUrls,
    cachedUrls,
    emitInstall: async () => {
      const waits: Promise<unknown>[] = [];
      listeners.get("install")?.({
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      });
      await Promise.all(waits);
    },
    emitFetch: async (url: string, method = "GET", mode = "cors") => {
      let promised: Promise<unknown> | null = null;
      listeners.get("fetch")?.({
        request: { url, method, mode },
        respondWith: (p: Promise<unknown>) => {
          promised = p;
        },
      });
      if (!promised) {
        return { responded: false };
      }
      const response = (await promised) as { status: number; text: () => Promise<string> };
      return { responded: true, response };
    },
  };
}

describe("offline-sw precache", () => {
  it("precaches shell, built chunks, fonts, hive assets, and manifest/icons only", async () => {
    const html = `<!DOCTYPE html><html><head>
      <script type="module" src="/assets/index-abc123.js"></script>
      <link rel="stylesheet" href="/assets/index-def456.css">
    </head></html>`;
    const sw = loadSwHarness(html);
    await sw.emitInstall();

    expect(sw.addedUrls).toContain("/");
    expect(sw.addedUrls).toContain("/index.html");
    expect(sw.addedUrls).toContain("/assets/index-abc123.js");
    expect(sw.addedUrls).toContain("/assets/index-def456.css");
    expect(sw.addedUrls).toContain("/manifest.webmanifest");
    expect(sw.addedUrls).toContain("/icons/icon-192.png");
    expect(sw.addedUrls).toContain("/fonts/JetBrainsMono-Regular.woff2");
    expect(sw.addedUrls).toContain("/look/fonts/eb-garamond-400.woff2");
    expect(sw.addedUrls).toContain("/look/fondo/assets/celdas.json");
    expect(sw.addedUrls).toContain("/look/fondo/assets/celdas.png");
    expect(sw.addedUrls).toContain("/look/fondo/assets/panal.webp");

    for (const url of sw.addedUrls) {
      expect(url).not.toMatch(/^\/(api|auth|ws|mcp|turn|push)(\/|$)/);
      expect(url).not.toMatch(/^\/home\/.*\.webp$/);
    }
  });

  it("keeps /api/*, /auth/*, /ws/*, /mcp, SW scripts, and /home/*.webp out of cache (network-only)", async () => {
    const sw = loadSwHarness("<html></html>");
    await sw.emitInstall();

    for (const path of [
      "https://remote.univerlab.org/api/hosts",
      "https://remote.univerlab.org/auth/me",
      "https://remote.univerlab.org/ws/device",
      "https://remote.univerlab.org/mcp",
      "https://remote.univerlab.org/offline-sw.js",
      "https://remote.univerlab.org/push-sw.js",
      "https://remote.univerlab.org/version.json",
      "https://remote.univerlab.org/home/story/desk-night.webp",
    ]) {
      const res = await sw.emitFetch(path);
      expect(res.responded, `${path} must stay network-only`).toBe(false);
    }
    expect(sw.cachedUrls).toEqual([]);
  });

  it("uses network-first for online navigation and falls back to cached shell offline", async () => {
    const onlineSw = loadSwHarness("<html><body>precached</body></html>", false);
    await onlineSw.emitInstall();

    const liveRes = await onlineSw.emitFetch("https://remote.univerlab.org/", "GET", "navigate");
    expect(liveRes.responded).toBe(true);
    expect(liveRes.response?.status).toBe(200);
    expect(await liveRes.response?.text()).toBe("live:/");

    const offlineSw = loadSwHarness("<html><body>shell</body></html>", true);
    await offlineSw.emitInstall();

    const res = await offlineSw.emitFetch("https://remote.univerlab.org/index.html", "GET", "navigate");
    expect(res.responded).toBe(true);
    expect(res.response?.status).toBe(200);
    expect(await res.response?.text()).toContain("shell");
  });
});
