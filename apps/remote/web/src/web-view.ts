// SPDX-License-Identifier: Apache-2.0
// The owner's phone-tunnel screen: the session's forwarded host-local
// ports, and one opened page rendered inside the Remote. The page runs in
// a sandboxed iframe with an opaque origin (no allow-same-origin), so it
// shares nothing with the Remote: no storage, no cookies, no session.
// Absolute-path refs (/x.css, /img, /app.js) are fetched through the
// tunnel and inlined as blob URLs; in-page link taps are intercepted and
// fetched the same way. Closing the screen closes the tunnel.

import { b64encode } from "./crypto.js";
import {
  buildTunnelClose,
  buildTunnelOpen,
  buildTunnelPorts,
  parseTunnelList,
  TunnelFetcher,
} from "./web-tunnel.js";
import type { TunnelPort, TunnelResponse } from "./web-tunnel.js";
import { newReqId } from "./protocol.js";

export interface WebViewDeps {
  /** Send one frame; false when nothing went out. */
  send: (data: string) => boolean;
}

interface OpenPage {
  port: number;
  path: string;
  srcdoc: string;
}

/** External ref schemes the tunnel never fetches (left to the sandbox). */
function isExternalRef(ref: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref) && !ref.startsWith("/");
}

/** A 127.0.0.1 URL back to a tunnel path, or null when it leaves the page. */
function tunnelPathOf(port: number, ref: string): string | null {
  if (ref.startsWith("/")) {
    return ref.split("#")[0] ?? ref;
  }
  if (!isExternalRef(ref)) {
    return null;
  }
  try {
    const url = new URL(ref);
    if (url.hostname === "127.0.0.1" && Number(url.port) === port) {
      return `${url.pathname}${url.search}`.split("#")[0] ?? "/";
    }
  } catch {
    // Not a URL at all: a bare relative ref, resolved by the caller.
  }
  return null;
}

/** Resolve a relative ref against the page's path, staying in-path. */
export function resolveTunnelPath(base: string, ref: string, port: number): string | null {
  const direct = tunnelPathOf(port, ref);
  if (direct !== null) {
    return direct;
  }
  if (isExternalRef(ref) || ref === "" || ref.startsWith("#")) {
    return null;
  }
  const clean = ref.split("#")[0] ?? "";
  if (clean === "") {
    return null;
  }
  const dir = base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : "/";
  const stacked = `${dir}${clean}`;
  const parts: string[] = [];
  for (const part of stacked.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** Blob URL when the platform has it, else a data: URL (tests, old WebViews). */
function objectUrl(bytes: Uint8Array, mime: string, owned: string[]): string {
  const create = globalThis.URL?.createObjectURL?.bind(globalThis.URL);
  if (typeof create === "function") {
    try {
      const url = create(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }));
      owned.push(url);
      return url;
    } catch {
      // Fall through to the data: URL below.
    }
  }
  return `data:${mime};base64,${b64encode(bytes)}`;
}

const NAV_SCRIPT =
  `(function(){document.addEventListener("click",function(e){` +
  `var t=e.target&&e.target.closest?e.target.closest("a[href]"):null;` +
  `if(!t)return;var h=t.getAttribute("href")||"";` +
  `if(!h||h.charAt(0)==="#")return;` +
  `if(/^(?:[a-z][a-z0-9+.-]*:|\\/\\/)/i.test(h)&&h.charAt(0)!=="/")return;` +
  `e.preventDefault();parent.postMessage({t:"tunnel-nav",path:h},"*");});})();`;

/**
 * The owner's tunnel screen. Mounted by the session chrome (the side
 * panel's Web entry) only when the viewer is not a guest; guests never
 * construct one and the guest guard drops every tunnel frame they send.
 */
export class WebView {
  private readonly send: (data: string) => boolean;
  private readonly fetcher: TunnelFetcher;
  private slot: HTMLElement | null = null;
  private ports: TunnelPort[] = [];
  private pendingReq: string | null = null;
  private pendingOpen: number | null = null;
  private openPort: number | null = null;
  private page: OpenPage | null = null;
  private loading = false;
  private error: string | null = null;
  // Whether the host speaks tunnel_ports: an older host does not, and the
  // tab says so instead of loading forever. True until a greeting says
  // otherwise, so the screen keeps its old shape before the first hello.
  private supported = true;
  private frame: HTMLIFrameElement | null = null;
  private ownedUrls: string[] = [];
  private readonly changeListeners = new Set<() => void>();
  // Every mount bumps the generation: late fetches from a closed screen
  // never paint into whatever the slot holds now.
  private generation = 0;

  constructor(deps: WebViewDeps) {
    this.send = deps.send;
    this.fetcher = new TunnelFetcher(deps.send);
  }

  /** The ports last listed, for the side panel's badge. */
  get listedPorts(): TunnelPort[] {
    return [...this.ports];
  }

  /** True while a page (not the ports list) shows. */
  get isPageOpen(): boolean {
    return this.openPort !== null;
  }

  /**
   * Follow the tunnel: the listener runs after every change to the
   * ports or the open page, even with no slot mounted (render is a
   * no-op then, the notice is not). Returns its own unsubscribe.
   */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of [...this.changeListeners]) {
      listener();
    }
  }

  /** The greeting carries what the host speaks: without "tunnel" the tab
   * names the old host instead of loading forever. A reconnect to a newer
   * host brings the list back with the next mount. */
  handleHello(features: string[]): void {
    const next = features.includes("tunnel");
    if (next === this.supported) {
      return;
    }
    this.supported = next;
    if (!next) {
      this.fetcher.cancelAll();
      this.revokeUrls();
      this.ports = [];
      this.pendingReq = null;
      this.pendingOpen = null;
      this.openPort = null;
      this.page = null;
      this.frame = null;
      this.loading = false;
      this.error = null;
    }
    this.render();
  }

  mount(slot: HTMLElement): void {
    this.unmount();
    this.slot = slot;
    this.generation += 1;
    globalThis.window?.addEventListener("message", this.onMessage);
    if (this.supported) {
      this.requestPorts();
    }
    // A re-mount with a page still open (layout change) refetches it, so
    // the screen never shows a stale document against a live tunnel.
    // Nothing to refetch on an old host: it never offered the tunnel.
    if (this.openPort !== null && this.supported) {
      this.loading = true;
      void this.fetchPage(this.openPort, this.page?.path ?? "/");
    }
    this.render();
  }

  unmount(): void {
    this.generation += 1;
    globalThis.window?.removeEventListener("message", this.onMessage);
    this.fetcher.cancelAll();
    this.revokeUrls();
    this.frame = null;
    this.slot = null;
  }

  /**
   * The route leaves or the screen closes: drop fetches, close the
   * tunnel, back to the list. Sends nothing when no page is open, so a
   * plain session switch stays quiet; the list refreshes on the next
   * mount (and on the list's own Refresh).
   */
  close(): void {
    const port = this.openPort;
    this.fetcher.cancelAll();
    this.revokeUrls();
    this.openPort = null;
    this.pendingOpen = null;
    this.pendingReq = null;
    this.page = null;
    this.loading = false;
    this.error = null;
    this.frame = null;
    if (port !== null) {
      this.send(buildTunnelClose(newReqId(), port));
    }
    this.render();
  }

  /** One inbound frame: true when the tunnel screen consumed it. */
  handleFrame(frame: unknown): boolean {
    if (this.fetcher.handleFrame(frame)) {
      return true;
    }
    const list = parseTunnelList(frame);
    if (list) {
      this.ports = list.ports;
      if (this.pendingReq !== null && list.req === this.pendingReq) {
        this.pendingReq = null;
        const port = this.pendingOpen;
        this.pendingOpen = null;
        if (port !== null) {
          if (list.ports.some((entry) => entry.port === port)) {
            void this.fetchPage(port, "/");
          } else {
            this.openPort = null;
            this.loading = false;
            this.error = `Port ${port} is not forwarded`;
            this.render();
          }
        } else {
          this.render();
        }
      } else {
        this.render();
      }
      return true;
    }
    if (
      typeof frame === "object" &&
      frame !== null &&
      (frame as Record<string, unknown>).t === "error" &&
      typeof (frame as Record<string, unknown>).req === "string" &&
      (frame as Record<string, unknown>).req === this.pendingReq
    ) {
      this.pendingReq = null;
      const refused = this.pendingOpen;
      this.pendingOpen = null;
      this.openPort = null;
      this.loading = false;
      const code = (frame as Record<string, unknown>).code;
      const reason = typeof code === "string" && code !== "" ? ` (${code})` : "";
      this.error = refused === null ? `Could not open the page${reason}` : `Could not open port ${refused}${reason}`;
      this.render();
      return true;
    }
    return false;
  }

  /** Ask the host for the forwarded ports. Sends nothing when the host
   * never offered the tunnel: an old host would only answer an error. */
  requestPorts(): void {
    if (!this.supported) {
      return;
    }
    const req = newReqId();
    this.pendingReq = req;
    // A Refresh while an open is still in flight must not cancel it: the
    // list that answers this request still carries the open through.
    this.send(buildTunnelPorts(req));
  }

  /** Open one port: forward it, then fetch its root page through it. */
  openPortView(port: number): void {
    if (!this.supported) {
      return;
    }
    this.error = null;
    this.page = null;
    this.openPort = port;
    this.loading = true;
    const req = newReqId();
    this.pendingReq = req;
    this.pendingOpen = port;
    this.send(buildTunnelOpen(req, port));
    this.render();
  }

  /** Follow an in-page link: fetch the path through the same forward. */
  openPath(port: number, path: string): void {
    if (this.openPort !== port) {
      return;
    }
    this.error = null;
    this.loading = true;
    this.render();
    void this.fetchPage(port, path);
  }

  private async fetchPage(port: number, path: string): Promise<void> {
    const generation = this.generation;
    let response: TunnelResponse;
    try {
      response = await this.fetcher.fetch(port, path);
    } catch (error) {
      if (generation !== this.generation || this.openPort !== port) {
        return;
      }
      this.loading = false;
      if (this.page === null) {
        this.openPort = null;
        this.error = error instanceof Error ? `Could not open the page (${error.message})` : "Could not open the page";
      } else {
        this.error = error instanceof Error ? `Could not open ${path} (${error.message})` : `Could not open ${path}`;
      }
      this.render();
      return;
    }
    if (generation !== this.generation || this.openPort !== port) {
      return;
    }
    const mime = response.headers["content-type"]?.split(";")[0]?.trim() ?? "";
    if (!mime.includes("html") && !mime.includes("text") && mime !== "") {
      this.loading = false;
      this.error = `Port ${port}${path} is not a page (${mime || "unknown type"})`;
      this.render();
      return;
    }
    const html = new TextDecoder().decode(response.bytes);
    const srcdoc = await this.rewritePage(port, path, html);
    if (generation !== this.generation || this.openPort !== port) {
      return;
    }
    this.page = { port, path, srcdoc };
    this.loading = false;
    this.error = null;
    this.render();
  }

  private async rewritePage(port: number, path: string, html: string): Promise<string> {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("base").forEach((base) => base.remove());
    const cache = new Map<string, string>();
    const inline = async (target: string): Promise<string | null> => {
      const resolved = resolveTunnelPath(path, target, port);
      if (resolved === null) {
        return null;
      }
      const cached = cache.get(resolved);
      if (cached !== undefined) {
        return cached;
      }
      let response: TunnelResponse;
      try {
        response = await this.fetcher.fetch(port, resolved);
      } catch {
        return null;
      }
      const mime = response.headers["content-type"]?.split(";")[0]?.trim() || "application/octet-stream";
      const url = objectUrl(response.bytes, mime, this.ownedUrls);
      cache.set(resolved, url);
      return url;
    };
    const inlineCss = async (cssPath: string, css: string): Promise<string> => {
      const rewritten = await this.rewriteCssUrls(port, cssPath, css, inline);
      return rewritten;
    };
    const assets: Promise<void>[] = [];
    doc.querySelectorAll("link[rel][href]").forEach((link) => {
      const rel = (link.getAttribute("rel") ?? "").toLowerCase();
      const href = link.getAttribute("href") ?? "";
      if (!rel.split(/\s+/).includes("stylesheet") || href === "" || isExternalRef(href) && tunnelPathOf(port, href) === null) {
        return;
      }
      assets.push(
        (async () => {
          const resolved = resolveTunnelPath(path, href, port);
          if (resolved === null) {
            return;
          }
          let response: TunnelResponse;
          try {
            response = await this.fetcher.fetch(port, resolved);
          } catch {
            link.remove();
            return;
          }
          const css = new TextDecoder().decode(response.bytes);
          const style = doc.createElement("style");
          style.textContent = await inlineCss(resolved, css);
          link.replaceWith(style);
        })(),
      );
    });
    doc.querySelectorAll("[src]").forEach((element) => {
      const src = element.getAttribute("src") ?? "";
      if (src === "" || src.startsWith("#") || src.startsWith("data:") || src.startsWith("blob:")) {
        return;
      }
      if (isExternalRef(src) && tunnelPathOf(port, src) === null) {
        return;
      }
      assets.push(
        (async () => {
          const url = await inline(src);
          if (url === null) {
            element.removeAttribute("src");
            return;
          }
          element.setAttribute("src", url);
        })(),
      );
    });
    doc.querySelectorAll("style").forEach((style) => {
      const css = style.textContent ?? "";
      if (css === "") {
        return;
      }
      assets.push(
        (async () => {
          style.textContent = await inlineCss(path, css);
        })(),
      );
    });
    doc.querySelectorAll("[style]").forEach((element) => {
      const css = element.getAttribute("style") ?? "";
      if (!css.includes("url(")) {
        return;
      }
      assets.push(
        (async () => {
          element.setAttribute("style", await inlineCss(path, css));
        })(),
      );
    });
    doc.querySelectorAll("[srcset]").forEach((element) => {
      const srcset = element.getAttribute("srcset") ?? "";
      if (srcset === "") {
        return;
      }
      assets.push(
        (async () => {
          const rewritten = await this.rewriteSrcset(port, path, srcset, inline);
          if (rewritten === null) {
            element.removeAttribute("srcset");
          } else {
            element.setAttribute("srcset", rewritten);
          }
        })(),
      );
    });
    await Promise.all(assets);
    const script = doc.createElement("script");
    script.textContent = NAV_SCRIPT;
    doc.documentElement.appendChild(script);
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  }

  private async rewriteCssUrls(
    port: number,
    cssPath: string,
    css: string,
    inline: (target: string) => Promise<string | null>,
  ): Promise<string> {
    const matches = [...css.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"']+))\s*\)/g)];
    let rewritten = css;
    for (const match of matches) {
      const target = match[1] ?? match[2] ?? match[3] ?? "";
      if (target === "" || target.startsWith("data:") || target.startsWith("blob:") || target.startsWith("#")) {
        continue;
      }
      const resolved = resolveTunnelPath(cssPath, target, port);
      if (resolved === null) {
        continue;
      }
      const url = await inline(target.startsWith("/") ? target : `${cssPath.slice(0, cssPath.lastIndexOf("/") + 1)}${target}`);
      if (url !== null) {
        rewritten = rewritten.replace(match[0], `url("${url}")`);
      }
    }
    return rewritten;
  }

  /**
   * One srcset attribute through the tunnel: every candidate that names a
   * tunnel path is fetched and inlined, the rest stay byte-identical (an
   * absolute-URL candidate keeps working where it already did). Null when
   * every candidate failed, so the caller falls back to the inlined src.
   */
  private async rewriteSrcset(
    port: number,
    pagePath: string,
    srcset: string,
    inline: (target: string) => Promise<string | null>,
  ): Promise<string | null> {
    const out: string[] = [];
    for (const part of srcset.split(",")) {
      const trimmed = part.trim();
      if (trimmed === "") {
        continue;
      }
      const space = trimmed.search(/\s/);
      const target = space === -1 ? trimmed : trimmed.slice(0, space);
      const descriptor = space === -1 ? "" : trimmed.slice(space).trim();
      if (resolveTunnelPath(pagePath, target, port) === null) {
        out.push(trimmed);
        continue;
      }
      const url = await inline(target);
      if (url === null) {
        continue;
      }
      out.push(descriptor === "" ? url : `${url} ${descriptor}`);
    }
    return out.length === 0 ? null : out.join(", ");
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (this.frame === null || event.source !== this.frame.contentWindow) {
      return;
    }
    const data = event.data as unknown;
    if (typeof data !== "object" || data === null) {
      return;
    }
    const row = data as Record<string, unknown>;
    if (row.t !== "tunnel-nav" || typeof row.path !== "string") {
      return;
    }
    const current = this.page;
    if (current === null) {
      return;
    }
    const resolved = resolveTunnelPath(current.path, row.path, current.port);
    if (resolved === null) {
      return;
    }
    this.openPath(current.port, resolved);
  };

  private revokeUrls(): void {
    const revoke = globalThis.URL?.revokeObjectURL?.bind(globalThis.URL);
    if (typeof revoke === "function") {
      for (const url of this.ownedUrls) {
        try {
          revoke(url);
        } catch {
          // Already gone with the closing screen.
        }
      }
    }
    this.ownedUrls = [];
  }

  private render(): void {
    // The notice goes out even with no slot: the tab follows the tunnel
    // without the screen mounted, so it appears without opening Web.
    this.notify();
    const slot = this.slot;
    if (!slot) {
      return;
    }
    slot.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "web-view";
    if (this.openPort === null) {
      wrap.append(this.renderList());
    } else {
      wrap.append(this.renderPage());
    }
    slot.append(wrap);
  }

  private renderList(): HTMLElement {
    const list = document.createElement("div");
    list.className = "web-list";
    const title = document.createElement("h2");
    title.className = "pane-h";
    title.textContent = "Web";
    list.append(title);
    // An old host never offered the tunnel: name the update instead of a
    // loading state that never ends or a ports list that stays empty.
    if (!this.supported) {
      const note = document.createElement("p");
      note.className = "web-update";
      note.textContent = "Update Canopy on the host to a newer version to open local web pages.";
      list.append(note);
      return list;
    }
    if (this.error) {
      const note = document.createElement("p");
      note.className = "web-error";
      note.setAttribute("role", "alert");
      note.textContent = this.error;
      list.append(note);
    }
    if (this.ports.length === 0) {
      const empty = document.createElement("p");
      empty.className = "web-empty";
      empty.textContent = "No forwarded ports. Forward one on the host, e.g. canopy remote forward 3000.";
      list.append(empty);
    }
    const rows = document.createElement("ul");
    rows.className = "web-rows";
    for (const entry of this.ports) {
      const row = document.createElement("li");
      row.className = "web-row";
      const label = document.createElement("span");
      label.className = "web-port";
      label.textContent = `127.0.0.1:${entry.port}`;
      row.append(label);
      const open = document.createElement("button");
      open.type = "button";
      open.className = "web-open";
      open.textContent = "Open";
      open.setAttribute("aria-label", `Open port ${entry.port}`);
      open.addEventListener("click", () => this.openPortView(entry.port));
      row.append(open);
      rows.append(row);
    }
    list.append(rows);
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "web-refresh";
    refresh.textContent = "Refresh";
    refresh.addEventListener("click", () => {
      this.error = null;
      this.requestPorts();
      this.render();
    });
    list.append(refresh);
    return list;
  }

  private renderPage(): HTMLElement {
    const port = this.openPort ?? 0;
    const screen = document.createElement("div");
    screen.className = "web-screen";
    const bar = document.createElement("div");
    bar.className = "web-bar";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "web-back";
    back.textContent = "Ports";
    back.setAttribute("aria-label", "Back to ports");
    back.addEventListener("click", () => this.close());
    bar.append(back);
    const address = document.createElement("span");
    address.className = "web-address";
    address.textContent = `127.0.0.1:${port}${this.page?.path ?? ""}`;
    bar.append(address);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "web-close";
    close.textContent = "Close";
    close.setAttribute("aria-label", "Close page and tunnel");
    close.addEventListener("click", () => this.close());
    bar.append(close);
    screen.append(bar);
    if (this.error) {
      const note = document.createElement("p");
      note.className = "web-error";
      note.setAttribute("role", "alert");
      note.textContent = this.error;
      screen.append(note);
    }
    if (this.loading && this.page === null) {
      const loading = document.createElement("p");
      loading.className = "web-loading";
      loading.textContent = "Opening…";
      screen.append(loading);
    }
    if (this.page !== null) {
      const frame = document.createElement("iframe");
      frame.className = "web-frame";
      frame.title = `Local page on 127.0.0.1:${this.page.port}`;
      // Scripts run, but the opaque origin (no allow-same-origin) keeps
      // the page out of the Remote's storage, cookies and session.
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("srcdoc", this.page.srcdoc);
      this.frame = frame;
      screen.append(frame);
    }
    return screen;
  }
}
