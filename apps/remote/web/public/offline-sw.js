/* global self:readonly, caches:readonly, fetch:readonly, URL:readonly, Response:readonly */
// SPDX-License-Identifier: Apache-2.0
// Minimal offline shell Service Worker: precaches index.html, built JS/CSS
// app shell chunks, self-hosted fonts, tactile hive assets, and PWA
// manifest/icons. Explicitly excludes /api/*, /auth/*, /ws/*, /mcp, and
// /home/*.webp marketing scenes from precache and keeps auth/API/WS
// strictly network-only.

"use strict";

const CACHE_NAME = "canopy-offline-v2";

const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-48.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-48-maskable.png",
  "/icons/icon-192-maskable.png",
  "/icons/icon-512-maskable.png",
  "/look/tokens.css",
  "/look/banner/banner.css",
  "/look/colophon/colophon.css",
  "/look/fonts/fonts.css",
  "/fonts/CanopySymbols-Regular.woff2",
  "/fonts/JetBrainsMono-Bold.woff2",
  "/fonts/JetBrainsMono-Regular.woff2",
  "/look/fonts/eb-garamond-400.woff2",
  "/look/fonts/eb-garamond-400-italic.woff2",
  "/look/fonts/eb-garamond-500.woff2",
  "/look/fonts/old-standard-tt-400.woff2",
  "/look/fonts/old-standard-tt-400-italic.woff2",
  "/look/fonts/sometype-mono-400.woff2",
  "/look/fonts/sometype-mono-500.woff2",
  "/look/fondo/assets/celdas.json",
  "/look/fondo/assets/celdas.png",
  "/look/fondo/assets/panal.webp",
];

function isNetworkOnlyPath(pathname) {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/auth" ||
    pathname.startsWith("/auth/") ||
    pathname === "/ws" ||
    pathname.startsWith("/ws/") ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/turn" ||
    pathname.startsWith("/push/") ||
    pathname === "/offline-sw.js" ||
    pathname === "/push-sw.js" ||
    pathname === "/version.json"
  );
}

function isHeavyMarketingAsset(pathname) {
  return pathname.startsWith("/home/") && pathname.endsWith(".webp");
}

function extractShellAssets(html) {
  const assets = new Set();
  const re = /(?:src|href)=["'](\/assets\/[^"']+\.(?:js|css))["']/g;
  let match = re.exec(html);
  while (match !== null) {
    if (match[1]) {
      assets.add(match[1]);
    }
    match = re.exec(html);
  }
  return [...assets];
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE_URLS);
      try {
        const indexRes = (await cache.match("/")) ?? (await cache.match("/index.html"));
        if (indexRes) {
          const html = await indexRes.text();
          const chunks = extractShellAssets(html);
          if (chunks.length > 0) {
            await cache.addAll(chunks);
          }
        }
      } catch {
        // Optional built chunk discovery; runtime cache covers dev mode.
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      for (const name of names) {
        if (name.startsWith("canopy-offline-") && name !== CACHE_NAME) {
          await caches.delete(name);
        }
      }
      await self.clients.claim();
    })(),
  );
});

async function handleNavigate(cache, req) {
  try {
    const res = await fetch(req);
    if (res && res.status === 200 && res.type === "basic" && !res.redirected) {
      await cache.put(req, res.clone());
    }
    return res;
  } catch {
    // Prefer "/" over "/index.html" because static asset hosts may redirect
    // /index.html -> /, and a redirected cached response fails navigate.
    const cached =
      (await cache.match(req)) ??
      (await cache.match("/")) ??
      (await cache.match("/index.html"));
    if (cached) {
      return cached;
    }
    return new Response("Offline", { status: 503, statusText: "Offline" });
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") {
    return;
  }
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) {
    return;
  }
  if (isNetworkOnlyPath(url.pathname) || isHeavyMarketingAsset(url.pathname)) {
    return;
  }
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      if (req.mode === "navigate") {
        return handleNavigate(cache, req);
      }
      const cached = await cache.match(req);
      if (cached) {
        return cached;
      }
      try {
        const res = await fetch(req);
        if (res && res.status === 200 && res.type === "basic") {
          await cache.put(req, res.clone());
        }
        return res;
      } catch {
        return new Response("Offline", { status: 503, statusText: "Offline" });
      }
    })(),
  );
});
