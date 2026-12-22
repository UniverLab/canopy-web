// SPDX-License-Identifier: Apache-2.0
// Logged-out theatrical product stage and local fixture-backed demos for
// Sessions, Graphs, Shelf, and Push. Zero network calls: never fetches,
// opens a WebSocket, or requests host credentials.

import "./home-demo.css";
import { icon } from "./icons-dom.js";
import { renderMarkdown } from "./shelf-markdown.js";

type SessionsScenario = "tests" | "diff";
type GraphNodeId = "spec" | "build" | "verify";
type ShelfFileName = "08-remote-mcp.spec.md" | "diff.patch" | "status-check.log";

const SESSIONS_INITIAL = [
  "$ canopy status",
  "relay: encrypted (webrtc)",
  "ports: 0 open",
  "ready · choose a command below",
].join("\n");

const SESSIONS_FIXTURES: Record<SessionsScenario, readonly string[]> = {
  tests: [
    "$ npm test -- home-demo",
    " RUN  v2.1.8  apps/remote/web",
    " ✓ test/home-demo.test.ts (6 tests) 42ms",
    "   ✓ renders four acts without network calls",
    "   ✓ streams simulated sessions output",
    "   ✓ updates graph, shelf, and push fixtures",
    " Test Files  1 passed (1)",
  ],
  diff: [
    "$ git diff --stat",
    " apps/remote/web/src/entry-views.ts |  26 ++---",
    " apps/remote/web/src/home-demo.css  | 248 +++++++++++",
    " apps/remote/web/src/home-demo.ts   | 212 ++++++++++",
    " 3 files changed, 468 insertions(+), 18 deletions(-)",
    "working tree: 0 network calls, 0 open ports",
  ],
};

const GRAPH_CAPTIONS: Record<GraphNodeId, string> = {
  spec: "spec · 08-remote-mcp.spec.md drafted and scoped (2.4 KB, ready)",
  build: "build · compiled 3 modules in 1.4s (bundle delta +4.2 KB gzip)",
  verify: "verify · 12 checks green, 0 open ports, awaiting approval",
};

const SHELF_FIXTURES: Record<ShelfFileName, { markdown: boolean; body: string }> = {
  "08-remote-mcp.spec.md": {
    markdown: true,
    body: [
      "# Remote MCP Spec",
      "",
      "Expose host tools over the **E2E WebRTC** relay without opening inbound ports.",
      "",
      "- Transport: authenticated data channel",
      "- Policy: read-only by default",
      "- Output: `status-check.log` on completion",
    ].join("\n"),
  },
  "diff.patch": {
    markdown: false,
    body: [
      "diff --git a/src/relay.ts b/src/relay.ts",
      "--- a/src/relay.ts",
      "+++ b/src/relay.ts",
      "@@ -42,3 +42,4 @@ export function openChannel() {",
      "   const mode = 'webrtc-e2e';",
      "+  assertZeroOpenPorts(mode);",
      "   return { mode, encrypted: true };",
    ].join("\n"),
  },
  "status-check.log": {
    markdown: false,
    body: [
      "[14:21:08] lint      ok  (0 warnings)",
      "[14:21:11] typecheck ok  (strict)",
      "[14:21:19] vitest    ok  (6 passed, 0 failed)",
      "[14:21:19] net       ok  (0 fetch, 0 websocket)",
    ].join("\n"),
  },
};

const GRAPH_NODES: readonly { id: GraphNodeId; label: string; cx: number }[] = [
  { id: "spec", label: "spec", cx: 90 },
  { id: "build", label: "build", cx: 300 },
  { id: "verify", label: "verify", cx: 510 },
];

const SHELF_FILES: readonly ShelfFileName[] = [
  "08-remote-mcp.spec.md",
  "diff.patch",
  "status-check.log",
];

const PRIVACY_NOTE = `Signing in shares your GitHub username and numeric id with this relay, kept in a 30-day session cookie. Your sessions travel encrypted between your browser and your machine. <a href="https://univerlab.org/privacy/">Privacy</a>`;

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function renderGraphSvg(): string {
  const circles = GRAPH_NODES.map(
    (node) => `<circle class="home-graph-ring" cx="${node.cx}" cy="90" r="9"/>`,
  ).join("");
  return `
    <svg class="home-graph-svg" viewBox="0 0 600 180" fill="none" aria-hidden="true">
      <path id="home-graph-track" d="M 90 90 C 155 34, 235 34, 300 90 C 365 146, 445 146, 510 90" stroke="#3fb8b0" stroke-width="2" stroke-opacity="0.82"/>
      ${circles}
      <circle class="home-graph-dot" r="5" fill="#fde9ff">
        <animateMotion dur="5s" repeatCount="indefinite">
          <mpath href="#home-graph-track"/>
        </animateMotion>
      </circle>
    </svg>`;
}

/** Build the four-act logged-out product stage HTML. */
export function renderHomeDemoHtml(expired: boolean): string {
  const notice = expired ? `<p class="session-expired">Your session expired. Sign in again to continue.</p>` : "";
  const graphButtons = GRAPH_NODES.map(
    (node, index) => `<button type="button" class="home-action home-graph-node home-graph-node-${node.id}" data-graph-node="${node.id}" aria-pressed="${index === 0 ? "true" : "false"}">${node.label}</button>`,
  ).join("");
  const shelfButtons = SHELF_FILES.map(
    (file) => `<li><button type="button" class="home-action home-action-mono home-shelf-link" data-shelf-file="${file}" aria-expanded="false">${file}</button></li>`,
  ).join("");
  return `
    <main class="signin home-stage">
      <svg class="home-grain" aria-hidden="true">
        <filter id="home-grain-filter">
          <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" stitchTiles="stitch"/>
          <feColorMatrix type="saturate" values="0"/>
        </filter>
        <rect width="100%" height="100%" filter="url(#home-grain-filter)"/>
      </svg>

      <section class="home-act home-act-1" aria-label="Canopy remote">
        <div class="home-act-media">
          <img class="home-stage-img home-act1-img" src="/home/hero-terminal-stage.webp" alt="" width="1344" height="756" fetchpriority="high" decoding="async">
        </div>
        <div class="home-act1-copy">
          <h1 class="home-title">Canopy remote: your machine in any browser</h1>
          <p class="home-prose">Your terminals, graphs, and build artifacts stay on your own machine, reached over end-to-end encrypted WebRTC with zero open ports. Open a quiet window from any browser and keep the work running where it lives.</p>
          <div class="home-act1-actions">
            ${notice}
            <button type="button" class="signin-github home-action" id="signin-go">${icon("github")}Sign in with GitHub</button>
            <a class="home-action" href="#home-sessions-demo" data-demo-explore>Explore the demo</a>
          </div>
        </div>
        <div class="home-sessions-overlay" id="home-sessions-demo" aria-label="Sessions demo">
          <div class="home-sessions-status">
            <span class="home-live-dot" aria-hidden="true"></span>
            <span>sessions · live</span>
          </div>
          <pre class="home-sessions-log" data-sessions-log aria-live="polite" aria-atomic="false">${SESSIONS_INITIAL}</pre>
          <div class="home-sessions-actions">
            <button type="button" class="home-action home-action-mono" data-sessions-run="tests">Run tests</button>
            <button type="button" class="home-action home-action-mono" data-sessions-run="diff">Inspect diff</button>
          </div>
        </div>
      </section>

      <section class="home-act home-act-2" aria-label="Graphs demo">
        <img class="home-curtain" src="/home/optical-curtain.svg" alt="" width="1440" height="260" loading="lazy" decoding="async" aria-hidden="true">
        <div class="home-act2-stage">
          <img class="home-stage-img home-act2-img" src="/home/graphs-perspective-stage.webp" alt="" width="1344" height="756" loading="lazy" decoding="async">
          <div class="home-graph-overlay">
            <div class="home-graph-map">
              ${renderGraphSvg()}
              ${graphButtons}
            </div>
            <p class="home-graph-caption" data-graph-caption aria-live="polite">${GRAPH_CAPTIONS.spec}</p>
          </div>
        </div>
      </section>

      <section class="home-act home-act-3" aria-label="Shelf and Push demos">
        <div class="home-act3-inner">
          <div class="home-fixture">
            <h2 class="home-label">Shelf</h2>
            <ul class="home-shelf-list">${shelfButtons}</ul>
            <div class="home-shelf-preview" data-shelf-preview hidden></div>
          </div>
          <div class="home-fixture home-push">
            <h2 class="home-label">Push</h2>
            <p class="home-push-signal" data-push-status aria-live="polite">Gate ready: verify</p>
            <div class="home-push-actions">
              <button type="button" class="home-action" data-push-action="approve" aria-pressed="false">Approve</button>
              <button type="button" class="home-action" data-push-action="inspect" aria-expanded="false">Inspect</button>
            </div>
            <p class="home-push-detail" data-push-detail hidden>verify · lint ok, typecheck ok, 6 tests passed · local fixture only</p>
          </div>
        </div>
      </section>

      <section class="home-act home-act-4" aria-label="Sign in">
        <div class="home-act-media">
          <img class="home-stage-img home-act4-img" src="/home/closing-devices-ensemble.webp" alt="" width="1344" height="756" loading="lazy" decoding="async">
        </div>
        <div class="home-act4-copy">
          <p class="home-prose">Connect your machine once, and return to the same quiet room from any screen.</p>
          <button type="button" class="home-action" data-signin-go>Sign in with GitHub</button>
          <p class="home-privacy">${PRIVACY_NOTE}</p>
        </div>
      </section>
    </main>`;
}

function wireSessionsDemo(root: HTMLElement): void {
  const log = root.querySelector<HTMLElement>("[data-sessions-log]");
  if (log === null) return;
  let timers: ReturnType<typeof globalThis.setTimeout>[] = [];
  const clearTimers = (): void => {
    for (const id of timers) globalThis.clearTimeout(id);
    timers = [];
  };
  for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-sessions-run]")) {
    btn.addEventListener("click", () => {
      const scenario = btn.getAttribute("data-sessions-run") as SessionsScenario | null;
      if (scenario === null || !(scenario in SESSIONS_FIXTURES)) return;
      clearTimers();
      const lines = SESSIONS_FIXTURES[scenario];
      if (prefersReducedMotion()) {
        log.textContent = lines.join("\n");
        return;
      }
      log.textContent = lines[0] ?? "";
      lines.slice(1).forEach((line, index) => {
        const timer = globalThis.setTimeout(() => {
          if (!log.isConnected) {
            clearTimers();
            return;
          }
          log.textContent = `${log.textContent}\n${line}`;
        }, (index + 1) * 90);
        timers.push(timer);
      });
    });
  }
}

function wireGraphsDemo(root: HTMLElement): void {
  const caption = root.querySelector<HTMLElement>("[data-graph-caption]");
  if (caption === null) return;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-graph-node]")];
  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-graph-node") as GraphNodeId | null;
      if (id === null || !(id in GRAPH_CAPTIONS)) return;
      for (const other of buttons) other.setAttribute("aria-pressed", other === btn ? "true" : "false");
      caption.textContent = GRAPH_CAPTIONS[id];
    });
  }
}

function wireShelfDemo(root: HTMLElement): void {
  const preview = root.querySelector<HTMLElement>("[data-shelf-preview]");
  if (preview === null) {
    return;
  }
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-shelf-file]")];
  let active: ShelfFileName | null = null;
  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const file = btn.getAttribute("data-shelf-file") as ShelfFileName | null;
      if (file === null || !(file in SHELF_FIXTURES)) {
        return;
      }
      if (active === file) {
        active = null;
        preview.hidden = true;
        preview.replaceChildren();
        btn.setAttribute("aria-expanded", "false");
        return;
      }
      active = file;
      for (const other of buttons) {
        other.setAttribute("aria-expanded", other === btn ? "true" : "false");
      }
      const fixture = SHELF_FIXTURES[file];
      if (fixture.markdown) {
        const wrap = document.createElement("div");
        wrap.className = "viewer-md-wrap";
        wrap.append(renderMarkdown(fixture.body));
        preview.replaceChildren(wrap);
      } else {
        const pre = document.createElement("pre");
        pre.className = "home-shelf-pre";
        pre.textContent = fixture.body;
        preview.replaceChildren(pre);
      }
      preview.hidden = false;
    });
  }
}

function wirePushDemo(root: HTMLElement): void {
  const status = root.querySelector<HTMLElement>("[data-push-status]");
  const detail = root.querySelector<HTMLElement>("[data-push-detail]");
  const approve = root.querySelector<HTMLButtonElement>('[data-push-action="approve"]');
  const inspect = root.querySelector<HTMLButtonElement>('[data-push-action="inspect"]');
  if (status === null || detail === null || approve === null || inspect === null) {
    return;
  }
  let approved = false;
  let inspected = false;
  approve.addEventListener("click", () => {
    approved = !approved;
    status.textContent = approved ? "Approved" : "Gate ready: verify";
    approve.setAttribute("aria-pressed", approved ? "true" : "false");
    approve.textContent = approved ? "Reset gate" : "Approve";
  });
  inspect.addEventListener("click", () => {
    inspected = !inspected;
    detail.hidden = !inspected;
    inspect.setAttribute("aria-expanded", inspected ? "true" : "false");
  });
}

/** Attach sign-in, explore, and all four local fixture demo listeners. */
export function wireHomeDemo(root: HTMLElement, onSignIn: () => void): void {
  for (const btn of root.querySelectorAll<HTMLButtonElement>("#signin-go, [data-signin-go]")) {
    btn.addEventListener("click", onSignIn);
  }
  const explore = root.querySelector<HTMLAnchorElement>("[data-demo-explore]");
  explore?.addEventListener("click", (ev) => {
    ev.preventDefault();
    const target = root.querySelector<HTMLElement>("#home-sessions-demo");
    if (target === null) {
      return;
    }
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
    }
    target.querySelector<HTMLButtonElement>("[data-sessions-run]")?.focus({ preventScroll: true });
  });
  wireSessionsDemo(root);
  wireGraphsDemo(root);
  wireShelfDemo(root);
  wirePushDemo(root);
}
