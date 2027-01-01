// SPDX-License-Identifier: Apache-2.0
// Test-only session fixtures behind fake.html: seven sessions with long
// names and distinct card states (working, quiet, error and disconnected).
// Split out of fake-host.ts to stay under the line limit.
import type { SessionItem } from "./protocol.js";

export interface WireSessionItem {
  id: string;
  name: string;
  cli: string;
  model: string;
  workdir: string;
  status: string;
  kind: string;
  last_output_at: number | null;
}

/** Convert one in-memory SessionItem to its wire JSON shape. */
export function wireSessionItem(item: SessionItem): WireSessionItem {
  return {
    id: item.id,
    name: item.name,
    cli: item.cli,
    model: item.model,
    workdir: item.workdir,
    status: item.status,
    kind: item.kind,
    last_output_at: item.lastOutputAt === null ? null : Math.floor(item.lastOutputAt / 1000),
  };
}

/** Convert a list of SessionItems to their wire JSON shape. */
export function wireSessionItems(sessions: SessionItem[]): WireSessionItem[] {
  return sessions.map(wireSessionItem);
}

/** The seven fake sessions: four agents and three terminals. */
export function createFakeSessions(nowMs = Date.now()): SessionItem[] {
  return [
    {
      id: "alpha",
      name: "alpha-refactor-telemetry-pipeline",
      cli: "claude",
      model: "opus",
      workdir: "/home/u/projects/canopy-telemetry",
      status: "running",
      kind: "agent",
      lastOutputAt: nowMs - 5_000,
    },
    {
      id: "beta",
      name: "beta-review-authentication-headers",
      cli: "muse",
      model: "spark",
      workdir: "/home/u/projects/canopy-relay",
      status: "running",
      kind: "agent",
      lastOutputAt: nowMs - 90_000,
    },
    {
      id: "gamma",
      name: "gamma-migration-rollback-check",
      cli: "claude",
      model: "sonnet",
      workdir: "/home/u/projects/canopy-db",
      status: "running",
      kind: "agent",
      lastOutputAt: nowMs - 180_000,
    },
    {
      id: "smoke",
      name: "smoke",
      cli: "muse",
      model: "spark",
      workdir: "/home/u/demo",
      status: "running",
      kind: "agent",
      lastOutputAt: nowMs - 30_000,
    },
    {
      id: "shell",
      name: "shell",
      cli: "",
      model: "",
      workdir: "/home/u/demo",
      status: "running",
      kind: "terminal",
      lastOutputAt: nowMs - 120_000,
    },
    {
      id: "t-logs",
      name: "t-logs-production-relay-stream",
      cli: "",
      model: "",
      workdir: "/home/u/projects/canopy-relay",
      status: "running",
      kind: "terminal",
      lastOutputAt: nowMs - 240_000,
    },
    {
      id: "t-watch",
      name: "t-watch-vitest-integration-suite",
      cli: "",
      model: "",
      workdir: "/home/u/projects/canopy-web",
      status: "running",
      kind: "terminal",
      lastOutputAt: nowMs - 600_000,
    },
  ];
}

export interface FakeSessionsController {
  sessions: SessionItem[];
  wireItems: () => WireSessionItem[];
  /** Emit gamma exited(2) and begin ticking alpha once per owner list. */
  onOwnerListed: () => void;
}

/** Own the seven fake sessions and their live state transitions. */
export function createFakeSessionsController(args: {
  deliver: (frame: unknown) => void;
  hasSession: (id: string) => boolean;
  connDown: boolean;
}): FakeSessionsController {
  const sessions = createFakeSessions();
  let started = false;

  const tickAlpha = (): void => {
    if (args.connDown || !args.hasSession("alpha")) {
      return;
    }
    const alpha = sessions.find((item) => item.id === "alpha");
    if (!alpha || alpha.status !== "running") {
      return;
    }
    alpha.lastOutputAt = Date.now();
    // Single-session upsert keeps unrelated cards (e.g. smoke/shell) untouched.
    args.deliver({ t: "session_added", item: wireSessionItem(alpha) });
  };

  return {
    sessions,
    wireItems: () => wireSessionItems(sessions),
    onOwnerListed: () => {
      if (started) {
        return;
      }
      started = true;
      const gamma = sessions.find((item) => item.id === "gamma");
      if (gamma) {
        gamma.status = "exited";
        args.deliver({ t: "exited", id: "gamma", code: 2 });
      }
      if (!args.connDown) {
        // The first tick lands after the column's first paint notes the
        // initial stamp, and the short interval recovers even when a
        // loaded runner paints late and swallows one tick: the next tick
        // always carries a new whole second, so the Working window opens
        // inside the spec's poll window.
        globalThis.setTimeout(tickAlpha, 600);
        globalThis.setInterval(tickAlpha, 1_500);
      }
    },
  };
}
