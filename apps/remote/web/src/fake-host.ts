// SPDX-License-Identifier: Apache-2.0
// Test-only entry behind fake.html (served by vite dev, never built): the
// session shell driven by a fake host over an in-memory channel, which
// Playwright drives through window.__fake exactly like the daemon's protocol.

import type { Terminal } from "@xterm/xterm";
import { createShell } from "./app.js";
import { createFakeTranscribe } from "./fake-transcribe.js";
import { signOut } from "./auth.js";
import { CatalogStore } from "./catalog.js";
import { createChannelHandler } from "./channel.js";
import { b64encode } from "./crypto.js";
import { ALT_EXIT, buildAltScreen } from "./fake-alt-screen.js";
import { createFakeControl, fakeHelloFeatures } from "./fake-control.js";
import { createFakeDirs } from "./fake-dirs.js";
import { createFakeCentre, createFakeNotifications } from "./fake-host-notifications.js";
import { createFakeShelfDeleter } from "./fake-delete.js";
import { createFakeGraphs } from "./fake-graphs.js";
import { createFakeGraphStores, fakeGraphHooks } from "./fake-graph-wiring.js";
import { mountFakeGuest } from "./fake-guest.js";
import { createFakeKiller } from "./fake-kill.js";
import { createFakeMetrics } from "./fake-metrics.js";
import { createFakeResume } from "./fake-resume.js";
import { createFakeScheduler } from "./fake-schedule.js";
import { FAKE_CATALOG } from "./fake-catalog.js";
import { createFakeQuickPrompts } from "./fake-quick-prompts.js";
import { createFakeUploads } from "./fake-upload.js";
import { MetricsStore } from "./metrics-store.js";
import { PushController } from "./push.js";
import { createFakePush } from "./fake-push-kinds.js";
import { buildDirList } from "./dir-protocol.js";
import {
  buildCatalog,
  buildGraphControl,
  buildList,
  buildResumableList,
  buildSessionResume,
  buildSpawn,
  newReqId,
} from "./protocol.js";
import type { GraphControlAction, PromptDraft, SessionItem, ShelfItem } from "./protocol.js";
import { createFrameRouter } from "./router.js";
import { SessionController } from "./session.js";
import { ShelfController } from "./shelf-controller.js";
import { openSessionName, SessionStore } from "./sessions.js";
import { LONG_OUTPUT, RAW_PART } from "../test/fixtures/long-snapshot.js";
import { hostShelfImage, pushedShelfImage, smokeShelfImages } from "../test/fixtures/shelf-images.js";
import type { ShelfImage } from "../test/fixtures/shelf-images.js";
import { putRunShelfFiles } from "./fake-run-shelf.js";
import "./styles.css";
import "./keybar-clusters.css";
import "./session-desktop.css";
import "./home-desktop.css";

const b64 = (text: string): string => b64encode(new TextEncoder().encode(text));
// The terminal's recorded writes are bytes, exactly as xterm receives them;
// joining them before decoding keeps a character split across frames whole.
const joinBytes = (chunks: Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
};

const textOf = (chunks: Uint8Array[]): string => new TextDecoder().decode(joinBytes(chunks));

function composeText(draft: PromptDraft): string {
  const parts: string[] = [];
  if (draft.preset) {
    parts.push(`preset: ${draft.preset}`);
  }
  for (const section of draft.sections) {
    parts.push(`## ${section.title}\n${section.content}`);
  }
  if (draft.skills.length > 0) {
    parts.push(`skills: ${draft.skills.join(", ")}`);
  }
  if (draft.project) {
    parts.push(`project: ${draft.project}`);
  }
  return parts.join("\n\n");
}

// What the smoke session prints: a real canopy-like screen, so the
// operator's screenshots show the palette, the box drawing and the block
// elements instead of two grey lines.
const SMOKE_OUTPUT = [
  "$ muse run",
  "hello from the host",
  "",
  "\x1b[30m██\x1b[31m██\x1b[32m██\x1b[33m██\x1b[34m██\x1b[35m██\x1b[36m██\x1b[37m██\x1b[0m  normal",
  "\x1b[90m██\x1b[91m██\x1b[92m██\x1b[93m██\x1b[94m██\x1b[95m██\x1b[96m██\x1b[97m██\x1b[0m  bright",
  "\x1b[38;2;63;184;176mtruecolor 3fb8b0\x1b[0m",
  "┌──────────┐",
  "│ canopy   │",
  "│ session  │",
  "└──────────┘",
  "▁▂▃▄▅▆▇█",
  "\x1b[32m●\x1b[0m smoke · running · 80×24 · 2.3k tok",
].join("\r\n") + "\r\n";

function main(): void {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app element");
  }
  const store = new SessionStore();
  const catalog = new CatalogStore();
  const sent: unknown[] = [];
  const terminalOutput: Uint8Array[] = [];
  let seq = 7;
  // Each session's PTY size as the fake host holds it: 80×24 until a
  // resize changes it, and every change is announced as `resized`, the
  // way the real host tells every attached device.
  const ptySizes = new Map<string, { cols: number; rows: number }>();
  const ptySize = (id: string): { cols: number; rows: number } =>
    ptySizes.get(id) ?? { cols: 80, rows: 24 };
  const prevSizes = new Map<string, { cols: number; rows: number }>();
  const setPtySize = (id: string, cols: number, rows: number): void => {
    const current = ptySize(id);
    if (current.cols === cols && current.rows === rows) {
      return;
    }
    ptySizes.set(id, { cols, rows });
    deliver({ t: "resized", id, cols, rows });
  };
  let nextSpawn = 0;
  let promptError: { code: string; message: string } | null = null;

  const sessions: SessionItem[] = [
    {
      id: "smoke",
      name: "smoke",
      cli: "muse",
      model: "spark",
      workdir: "/home/u/demo",
      status: "running",
      kind: "agent",
      lastOutputAt: Date.now() - 30_000,
    },
    {
      id: "shell",
      name: "shell",
      cli: "",
      model: "",
      workdir: "/home/u/demo",
      status: "running",
      kind: "terminal",
      lastOutputAt: Date.now() - 120_000,
    },
  ];

  // Deliveries land in the owner's channel handler — or the guest
  // session's, once guest mode repoints them. Late-bound because guest
  // mode returns before the owner's wiring exists.
  let deliverInto: (raw: string) => void = () => {};
  const deliver = (frame: unknown): void => {
    deliverInto(JSON.stringify(frame));
  };

  // The shelf: three images for the smoke session, one on the host's
  // own shelf, one on the terminal's shelf the bridge never sends, and
  // one more the host pushes 2 s after attach.
  interface FakeShelfFile {
    item: ShelfItem;
    bytes: Uint8Array;
  }
  const startedAt = Date.now();
  const shelfFiles: FakeShelfFile[] = [];
  let shelfFileCounter = 0;
  let pushedFor: string | null = null;

  const putShelfFile = (
    image: ShelfImage,
    sessionId: string | null,
    from: string,
    ageMs: number,
  ): ShelfItem => {
    shelfFileCounter += 1;
    const item: ShelfItem = {
      file_id: `f${shelfFileCounter}`,
      session_id: sessionId,
      name: image.name,
      mime: image.mime,
      size: image.bytes.length,
      caption: image.caption,
      from,
      created_at: startedAt - ageMs,
      path: `${sessionId === null ? "/home/u/shelf" : "/home/u/demo"}/${image.name}`,
    };
    shelfFiles.push({ item, bytes: image.bytes });
    return item;
  };

  for (const [index, image] of smokeShelfImages().entries()) {
    putShelfFile(image, "smoke", "muse", (index + 1) * 60_000);
  }
  putShelfFile(hostShelfImage(), null, "canopy", 5 * 60_000);
  // A file on the terminal's own shelf that the bridge never sends:
  // shelf_list for a terminal session answers empty, so it never
  // surfaces in the union.
  putShelfFile(
    {
      name: "terminal-note.txt",
      mime: "text/plain",
      caption: "a terminal's note",
      bytes: new TextEncoder().encode("the bridge never sends terminal shelves\n"),
    },
    "shell",
    "shell",
    30_000,
  );

  const deleter = createFakeShelfDeleter({ deliver, files: shelfFiles });
  const killer = createFakeKiller({ deliver, sessions, ptySizes, prevSizes });
  const shelfItemsFor = (sessionId: string | null): ShelfItem[] => {
    if (sessionId !== null && sessions.find((item) => item.id === sessionId)?.kind === "terminal") {
      return [];
    }
    return shelfFiles
      .filter((file) => file.item.session_id === sessionId)
      .map((file) => file.item)
      .sort((a, b) => b.created_at - a.created_at);
  };

  const fakeUploads = createFakeUploads({ deliver, files: shelfFiles, sessions });

  const sessionItems = () =>
    sessions.map((item) => ({
      id: item.id,
      name: item.name,
      cli: item.cli,
      model: item.model,
      workdir: item.workdir,
      status: item.status,
      kind: item.kind,
      last_output_at: item.lastOutputAt === null ? null : Math.floor(item.lastOutputAt / 1000),
    }));

  const fakeParams = new URLSearchParams(globalThis.location.search);
  const fakeGraphs = createFakeGraphs(deliver, {
    steps: fakeParams.get("steps") === "on",
    board: fakeParams.get("board") === "on",
    empty: fakeParams.get("graphs") === "empty",
  });

  const fakeMetrics = createFakeMetrics({ deliver });

  const fakeResume = createFakeResume({ deliver, sessions });

  const fakeDirs = createFakeDirs({ deliver });

  const fakeScheduler = createFakeScheduler({ deliver, compose: composeText });
  const fakeQuick = createFakeQuickPrompts({ deliver });
  const fakeTranscribe = createFakeTranscribe({ deliver });

  // Guest mode (?screen=guest): the hub's grant over the sessions the
  // owner holds, enforced the way the hub enforces it — the list carries
  // only granted ids and any other attach is forbidden. `grant=none`
  // names no session, so the guest is untrusted: an empty list and every
  // attach denied.
  // ?runfile=1: the two HTML files of the run tests (fake-run-shelf.ts).
  if (fakeParams.get("runfile") === "1") {
    putRunShelfFiles(putShelfFile);
  }
  const guestGrant: string[] | null =
    fakeParams.get("screen") === "guest" ? (fakeParams.get("grant")?.split(",") ?? ["smoke"]) : null;
  const fakeNotifications = createFakeNotifications(deliver, guestGrant !== null);
  const fakePush = createFakePush(deliver);

  const send = (data: string): boolean => {
    const frame = JSON.parse(data) as {
      t: string;
      id?: string;
      req?: string;
      text?: string;
      kind?: string;
      cli?: string;
      workdir?: string;
      path?: string;
      name?: string;
      file_id?: string;
      interval?: number;
      draft?: PromptDraft;
      size?: number;
      sha256?: string;
      mime?: string;
      part?: number;
      parts?: number;
      data?: string;
      data_b64?: string;
      cols?: number;
      rows?: number;
      fire_at?: string;
      schedule_id?: string;
    };
    sent.push(frame);
    if (frame.t === "list") {
      if (guestGrant === null) {
        deliver({ t: "sessions", req: frame.req, items: sessionItems() });
      } else {
        // The owner holds smoke and secret; the grant decides what the
        // guest's list carries.
        const held = [
          ...sessionItems(),
          {
            id: "secret",
            name: "secret",
            cli: "muse",
            model: "spark",
            workdir: "/home/u/secret",
            status: "running",
            kind: "agent",
            last_output_at: null,
          },
        ];
        deliver({ t: "sessions", req: frame.req, items: held.filter((item) => guestGrant.includes(item.id)) });
      }
    } else if (frame.t === "catalog") {
      deliver({ t: "catalog", req: frame.req, ...FAKE_CATALOG });
    } else if (fakeGraphs.handle(frame)) {
      // graphs, graph_watch and graph_unwatch: answered by the fixtures.
    } else if (fakeMetrics.handle(frame)) {
      // host.metrics.watch/unwatch: a frame at once, then every interval.
    } else if (frame.t === "attach" && typeof frame.id === "string") {
      if (guestGrant !== null && !guestGrant.includes(frame.id)) {
        deliver({ t: "error", code: "forbidden", id: frame.id });
      } else {
        // How the real host splits a snapshot: raw parts of RAW_PART
        // bytes, every part base64 encoded on its own, so each one may
        // end in `=` padding. ?snapshot=long picks a body over 30 KB
        // (three parts), the smoke screen fits one part.
        const text = fakeParams.get("snapshot") === "long" ? LONG_OUTPUT : SMOKE_OUTPUT;
        const bytes = new TextEncoder().encode(text);
        const parts: string[] = [];
        for (let offset = 0; offset < bytes.length; offset += RAW_PART) {
          const slice = bytes.subarray(offset, Math.min(bytes.length, offset + RAW_PART));
          parts.push(b64encode(slice));
        }
        const { cols, rows } = ptySize(frame.id);
        deliver({ t: "snapshot", id: frame.id, cols, rows, seq, data: parts[0]! });
        const mores = parts.slice(1);
        // A one-part snapshot still closes its stream, the way the host's
        // framing always ends with a final part.
        if (mores.length === 0) {
          mores.push(b64encode(new Uint8Array(0)));
        }
        for (const [index, data] of mores.entries()) {
          deliver({ t: "snapshot_more", id: frame.id, data, last: index === mores.length - 1 });
        }
        const attached = frame.id;
        if (pushedFor === null) {
          pushedFor = attached;
          globalThis.setTimeout(() => {
            const item = putShelfFile(pushedShelfImage(), attached, "muse", 0);
            deliver({ t: "shelf_added", item });
          }, 2000);
        }
      }
    } else if (
      frame.t === "resize" &&
      typeof frame.id === "string" &&
      typeof frame.cols === "number" &&
      typeof frame.rows === "number"
    ) {
      if (!prevSizes.has(frame.id)) {
        prevSizes.set(frame.id, ptySize(frame.id));
      }
      setPtySize(frame.id, frame.cols, frame.rows);
    } else if (frame.t === "resize_release" && typeof frame.id === "string" && frame.id !== "") {
      // The device gives the size back: the host's own TUI re-asserts the
      // size it held before this device took control.
      const prev = prevSizes.get(frame.id) ?? { cols: 80, rows: 24 };
      prevSizes.delete(frame.id);
      setPtySize(frame.id, prev.cols, prev.rows);
    } else if (killer.handle(frame)) {
      // kill{req,id}: ok or error, then exited and session_removed.
    } else if (fakeUploads.handle(frame)) {
      // shelf_put_begin/part/end/abort: stored on the target shelf.
    } else if (frame.t === "shelf_list") {
      const id = typeof frame.id === "string" && frame.id !== "" ? frame.id : null;
      const reply: Record<string, unknown> = {
        t: "shelf",
        req: frame.req,
        items: shelfItemsFor(id),
      };
      if (id !== null) {
        reply.id = id;
      }
      deliver(reply);
    } else if (frame.t === "shelf_get" && typeof frame.req === "string" && typeof frame.file_id === "string") {
      const file = shelfFiles.find((row) => row.item.file_id === frame.file_id);
      if (!file) {
        deliver({ t: "error", req: frame.req, code: "not_found", message: "no such file" });
      } else {
        // 12 KiB parts, so even the smallest shelf crosses a boundary.
        const PART = 12 * 1024;
        const total = file.bytes.length;
        const partCount = Math.max(1, Math.ceil(total / PART));
        for (let part = 0; part < partCount; part += 1) {
          const slice = file.bytes.subarray(part * PART, Math.min(total, (part + 1) * PART));
          deliver({
            t: "file",
            req: frame.req,
            file_id: file.item.file_id,
            part,
            data: b64encode(slice),
            last: part === partCount - 1,
          });
        }
      }
    } else if (deleter.handle(frame)) {
      // shelf_delete: ok plus the removed broadcast, or an error.
    } else if (fakePush.handle(frame)) {
      // push_key, push_subscribe, push_unsubscribe, push_prefs and push_prefs_set.
    } else if (fakeNotifications.handle(frame)) { // notifications_list and notifications_read
    } else if (typeof frame.req !== "string" || frame.req === "") {
      // Every request frame from here on carries a req: without one the
      // real host refuses it, so the fake answers bad_request too.
      deliver({ t: "error", code: "bad_request", message: "frame needs a req" });
    } else if (fakeDirs.handle(frame)) {
      // dir_list: the fixture tree answers or refuses.
    } else if (frame.t === "spawn") {
      nextSpawn += 1;
      const id = `spawned-${nextSpawn}`;
      const terminal = frame.kind === "terminal";
      const item: SessionItem = {
        id,
        name: frame.name ?? id,
        cli: terminal ? "" : (frame.cli ?? ""),
        model: "",
        workdir: frame.workdir ?? "",
        status: "running",
        kind: terminal ? "terminal" : "agent",
        lastOutputAt: null,
      };
      sessions.push(item);
      deliver({ t: "spawned", req: frame.req, id });
      deliver({ t: "session_added", item: sessionItems()[sessions.length - 1] });
    } else if (fakeResume.handle(frame)) {
      // resumable_list and session_resume: the fixtures answer.
    } else if (frame.t === "compose") {
      const draft = frame.draft ?? { sections: [], skills: [] };
      deliver({ t: "composed", req: frame.req, text: composeText(draft) });
    } else if (fakeTranscribe.handle(frame)) {
      // transcribe parts and transcribe_cancel: the fake BYO STT answers once all arrived.
    } else if (frame.t === "prompt" && typeof frame.req === "string") {
      if (promptError) {
        deliver({ t: "error", req: frame.req, code: promptError.code, message: promptError.message });
        promptError = null;
      } else {
        deliver({ t: "ok", req: frame.req });
      }
    } else if (fakeScheduler.handle(frame) || fakeQuick.handle(frame)) {
      // prompt_schedule, scheduled_list and scheduled_cancel; quick_prompts and quick_prompt.
    }
    return true;
  };

  // Guest mode: the /g/ session wiring against the fake host — no relay,
  // no peer, the same guest views, store, controller and router that
  // production mounts, already connected. Split into fake-guest.ts.
  if (fakeParams.get("screen") === "guest") {
    mountFakeGuest({
      root,
      inviteMode: fakeParams.get("invite"),
      send,
      setDeliverInto: (fn) => {
        deliverInto = fn;
      },
      resizeFromElsewhere: (cols: number, rows: number, id = "smoke") => {
        setPtySize(id, cols, rows);
      },
      pushOut: (text: string) => {
        seq += 1;
        deliver({ t: "out", id: "smoke", seq, data: b64(text) });
      },
      pushOutSplit: (text: string, cut: number) => {
        const bytes = new TextEncoder().encode(text);
        seq += 1;
        deliver({ t: "out", id: "smoke", seq, data: b64encode(bytes.slice(0, cut)) });
        seq += 1;
        deliver({ t: "out", id: "smoke", seq, data: b64encode(bytes.slice(cut)) });
      },
      sent: () => [...sent],
      clearSent: () => {
        sent.length = 0;
      },
      failNextPrompt: (code: string, message: string) => {
        promptError = { code, message };
      },
      graphTick: () => {
        fakeGraphs.tick();
      },
      pushMetrics: (patch?: Record<string, unknown>) => {
        fakeMetrics.pushMetrics(patch ?? {});
      },
    });
    return;
  }

  // The shelf and graph stores, wired as the real entry point wires them.
  const shelf = new ShelfController({ send, sessions: store });
  const { graphs, graphsSync } = createFakeGraphStores({
    send,
    root,
    onScreen: () => shell.isGraphsOnScreen(),
  });
  const metrics = new MetricsStore({ send });
  const notifications = createFakeCentre({ send, shelf, graphs, sessionKnown: (id) => store.get(id) !== null, shell: () => shell });
  // The push control, wired like production: the row repaints in place.
  let repaintHome: () => void = () => {};
  const push = new PushController({ send, onChange: () => repaintHome() });

  const shell = createShell(
    root,
    store,
    {
      onPair: () => {},
      onConnect: () => {},
      onDisconnect: () => {},
      onRetry: () => {},
      onPairAgain: () => {},
      onOpenSession: (id, spawnName) => {
        shell.showSession(id, openSessionName(id, store, spawnName));
      },
      onLeaveSession: () => {
        // Leave the view before closing the controller so teardown's
        // fitted resize goes out while the session is still attached.
        shell.showSessions();
        controller.close();
      },
      onAttachSession: (id) => {
        controller.open(id);
      },
      onDetachSession: () => {
        controller.close();
      },
      onSignOut: () => void doFakeSignOut(),
      onForgetDevice: () => void doFakeSignOut(),
      onKeyPress: (bytes) => {
        controller.sendInputBytes(bytes);
      },
      onTerminalInput: (bytes) => {
        controller.sendInputBytes(bytes);
      },
      onControlSize: (cols, rows) => {
        controller.sendResize(cols, rows);
      },
      onReleaseSize: () => {
        controller.releaseSize();
      },
      onKill: (req) => controller.kill(req),
      onSpawn: (spawn, req) => send(buildSpawn(req, spawn)),
      onResumableList: (req) => send(buildResumableList(req)),
      onResume: (id, req) => send(buildSessionResume(req, id)),
      onDirList: (path, req) => send(buildDirList(req, path)),
      onCompose: (draft, req) => send(JSON.stringify({ t: "compose", req, draft })),
      onSendDraft: (draft, req) => controller.sendPromptDraft(draft, req),
      onSendTyped: (text) => controller.sendInputText(text),
      onTranscribe: (req, mime, dataB64) => controller.sendTranscribe(req, mime, dataB64),
      onTranscribeCancel: (req) => controller.sendTranscribeCancel(req),
      onSchedule: (draft, fireAt, req) => controller.sendPromptSchedule(draft, fireAt, req),
      onScheduledList: (req) => controller.sendScheduledList(req),
      onScheduledCancel: (scheduleId, req) => controller.sendScheduledCancel(scheduleId, req),
      onQuickList: (req) => controller.sendQuickPromptsList(req),
      onQuickPrompt: (name, req) => controller.sendQuickPrompt(name, req),
      onGraphsRequest: () => {
        graphsSync.refresh();
      },
      onWatchGraph: (id) => {
        graphs.watch(id);
      },
      onUnwatchGraph: () => {
        graphs.unwatch();
      },
      onGraphControl: (req, id, action) => send(buildGraphControl(req, id, action)),
      onWatchMetrics: () => {
        metrics.watch();
      },
      onUnwatchMetrics: () => {
        metrics.unwatch();
      },
    },
    { catalog, shelf, graphs, graphsSync, metrics, push, notifications },
  );
  repaintHome = () => shell.repaintSessionsHome();

  const controller = new SessionController({
    send,
    terminal: () => ({
      write: (bytes) => {
        // Recorded here, not read back from the DOM: the WebGL renderer
        // has no .xterm-rows text to assert on.
        terminalOutput.push(bytes);
        shell.writeTerminal(bytes);
      },
      clear: () => {
        terminalOutput.length = 0;
        shell.clearTerminal();
      },
    }),
    onExited: (_id, code) => shell.showSessionExited(code),
  });

  // The smoke test drives the same routing the app uses.
  const router = createFrameRouter({ store, controller, shell, catalog, shelf, graphs, metrics, push, notifications });
  const frames = createChannelHandler({
    onSnapshot: router.handleSnapshot,
    onFrame: router.handleFrame,
  });
  deliverInto = (raw: string) => frames.push(raw);
  graphsSync.setLinked(true);

  // The real sign-out POST, so Playwright can stub or refuse /auth/logout
  // and watch the shell land on the sign-in screen or hold its error.
  async function doFakeSignOut(): Promise<void> {
    shell.setSignOutError(null);
    try {
      await signOut();
    } catch (err) {
      shell.setSignOutError(err instanceof Error ? err.message : "Could not sign out");
      return;
    }
    // Leave the view before closing the controller so an owned session
    // sends its fitted resize while the session is still attached.
    shell.setLogin(null);
    shell.showSignIn();
    controller.close();
  }

  // Playwright picks the opening screen: the sessions home by default,
  // the hosts list for the sign-out walk, the sign-in for the colophon,
  // the pair form for the header-band look.
  const screen = new URLSearchParams(globalThis.location.search).get("screen");
  const connectFake = (): void => {
    deliver({
      t: "hello",
      features: fakeHelloFeatures(globalThis.location.search),
      harnesses: ["muse", "claude"],
    });
  };
  shell.setLogin("smoke");
  if (screen === "signin") {
    connectFake();
    shell.setLogin(null);
    shell.showSignIn();
  } else if (screen === "pair") {
    connectFake();
    shell.showPair();
    shell.setOnlineHosts([{ host_id: "0123456789abcdef", label: "demo host" }]);
  } else if (screen === "hosts") {
    connectFake();
    shell.setPairedHosts([{ host_id: "h1", label: "demo host" }]);
    shell.showHosts();
  } else {
    shell.setHostLabel("smoke host");
    shell.setHostId("smoke");
    shell.showSessions();
    const goOnline = (): void => {
      connectFake();
      shell.setConnectionState("connected");
      // ?mcp=on: the computer has announced its MCP tokens (the AI-chats section shows).
      const mcpOn = fakeParams.get("mcp") === "on";
      shell.setOnlineHosts([{ host_id: "smoke", label: "smoke host", ...(mcpOn ? { mcp: true } : {}) }]);
      send(buildList(newReqId()));
      send(buildCatalog(newReqId()));
    };
    if (globalThis.navigator?.onLine === false) {
      shell.setConnectionState("offline");
      globalThis.window?.addEventListener("online", goOnline, { once: true });
    } else {
      goOnline();
    }
  }

  window.__fake = {
    sent: () => [...sent],
    clearSent: () => {
      sent.length = 0;
    },
    terminalText: () => textOf(terminalOutput),
    pushOut: (text: string) => {
      seq += 1;
      deliver({ t: "out", id: "smoke", seq, data: b64(text) });
    },
    pushOutSplit: (text: string, cut: number) => {
      const bytes = new TextEncoder().encode(text);
      seq += 1;
      deliver({ t: "out", id: "smoke", seq, data: b64encode(bytes.slice(0, cut)) });
      seq += 1;
      deliver({ t: "out", id: "smoke", seq, data: b64encode(bytes.slice(cut)) });
    },
    pushAltScreen: () => {
      seq += 1;
      const host = document.querySelector(".term-host") as (HTMLElement & { __xterm?: Terminal }) | null;
      const term = host?.__xterm;
      const rows = term?.rows ?? 24;
      const cols = term?.cols ?? 80;
      deliver({ t: "out", id: "smoke", seq, data: b64(buildAltScreen(rows, cols)) });
    },
    exitAltScreen: () => {
      seq += 1;
      deliver({ t: "out", id: "smoke", seq, data: b64(ALT_EXIT) });
    },
    bufferState: () => {
      const host = document.querySelector(".term-host") as (HTMLElement & { __xterm?: Terminal }) | null;
      const term = host?.__xterm;
      if (!term) {
        return null;
      }
      const active = term.buffer.active;
      const rows: string[] = [];
      for (let y = active.viewportY; y < active.viewportY + term.rows; y += 1) {
        rows.push(active.getLine(y)?.translateToString() ?? "");
      }
      return { type: active.type, rows, viewportY: active.viewportY, baseY: active.baseY };
    },
    bufferLastLine: () => {
      const host = document.querySelector(".term-host") as (HTMLElement & { __xterm?: Terminal }) | null;
      const term = host?.__xterm;
      if (!term) {
        return null;
      }
      const buffer = term.buffer.active;
      for (let y = buffer.length - 1; y >= 0; y -= 1) {
        const line = buffer.getLine(y)?.translateToString(true) ?? "";
        if (line.trim() !== "") {
          return line;
        }
      }
      return null;
    },
    failNextPrompt: (code: string, message: string) => {
      promptError = { code, message };
    },
    failNextKill: (code: string, message: string) => {
      killer.failNext(code, message);
    },
    graphTick: () => { fakeGraphs.tick(); },
    ...fakeGraphHooks(fakeGraphs),
    /** Send graph_control for the watched graph, straight at the host. */
    graphControl: createFakeControl(send, () => fakeGraphs.watchedId()),
    pushMetrics: (patch?: Record<string, unknown>) => {
      fakeMetrics.pushMetrics(patch ?? {});
    },
    raiseNotification: (patch: Record<string, unknown>) => fakeNotifications.raise(patch),
    resizeFromElsewhere: (cols: number, rows: number, id = "smoke") => {
      setPtySize(id, cols, rows);
    },
    notifyBad: (payload) => { deliver(payload); },
    connection: (state: string) => { shell.setConnectionState(state); },
  };
}

declare global {
  interface Window {
    __fake: {
      sent: () => unknown[];
      clearSent: () => void;
      terminalText: () => string;
      pushOut: (text: string) => void;
      /** Push one frame whose UTF-8 bytes are cut at `cut`, splitting a character. */
      pushOutSplit: (text: string, cut: number) => void;
      /** Paint the numbered-rows fullscreen fixture into the alternate buffer. */
      pushAltScreen?: () => void;
      /** Leave the alternate screen, back to the shell. */
      exitAltScreen?: () => void;
      /** The visible viewport rows plus the active buffer type, or null. */
      bufferState?: () => { type: string; rows: string[]; viewportY: number; baseY: number } | null;
      /** The bottom-most non-blank line in the active buffer, or null. */
      bufferLastLine?: () => string | null;
      failNextPrompt: (code: string, message: string) => void;
    notifyBad: (payload: unknown) => void;
    connection?: (state: string) => void;
      /** Advance the running graph fixture one step and push its state. */
      graphTick: () => void;
      graphHold?: (kind: "list" | "graph", on: boolean) => void;
      graphRelease?: () => void;
      /** Send graph_control for the watched graph, straight at the host. */
      graphControl?: (action: GraphControlAction) => void;
      /** Push one metrics frame, with the patch merged over the fixture. */
      pushMetrics: (patch?: Record<string, unknown>) => void;
      raiseNotification?: (patch: Record<string, unknown>) => void;
      /** Guest mode only: open one session by id, listed or not. */
      guestOpen?: (id: string) => void;
      /** Guest mode only: the canonical codes the invite form submitted. */
      guestInvites?: () => string[];
      /** Another device (or the host's TUI) resizes a session's PTY. */
      resizeFromElsewhere?: (cols: number, rows: number, id?: string) => void;
      /** Owner mode only: the next kill answers this error once. */
      failNextKill?: (code: string, message: string) => void;
    };
  }
}
main();
