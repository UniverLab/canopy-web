// SPDX-License-Identifier: Apache-2.0
// Session display helpers: the list labels protocol.ts used to own.
// Split out when protocol.ts hit the size gate; re-exported from there
// so every importer stays on protocol.js.

export function workdirBasename(workdir: string): string {
  const trimmed = workdir.replace(/\/+$/, "");
  if (trimmed === "") {
    return "";
  }
  const slash = trimmed.lastIndexOf("/");
  return slash < 0 ? trimmed : trimmed.slice(slash + 1);
}

export function formatLastOutput(nowMs: number, lastMs: number | null): string {
  if (lastMs === null) {
    return "no output yet";
  }
  const elapsed = Math.max(0, Math.floor((nowMs - lastMs) / 1000));
  if (elapsed < 60) {
    return `last output ${elapsed}s ago`;
  }
  const minutes = Math.floor(elapsed / 60);
  if (minutes < 60) {
    return `last output ${minutes}min ago`;
  }
  return `last output ${Math.floor(minutes / 60)}h ago`;
}

/** The rail's short age: `45s`, `2 min`, `1 h`, never the long sentence.
 * Only the computer layout's rail uses it; the phone rows and the session
 * menu keep formatLastOutput. */
export function shortAge(nowMs: number, lastMs: number | null): string {
  if (lastMs === null) {
    return "no output yet";
  }
  const elapsed = Math.max(0, Math.floor((nowMs - lastMs) / 1000));
  if (elapsed < 60) {
    return `${elapsed}s`;
  }
  const minutes = Math.floor(elapsed / 60);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  return `${Math.floor(minutes / 60)} h`;
}

// The status dot: green while the session runs, amber while it idles,
// grey once it exited. Unknown statuses get the default dot.
const STATUS_DOT: Record<string, string> = {
  running: "run",
  busy: "run",
  idle: "idle",
  waiting: "idle",
  exited: "dead",
  dead: "dead",
};

export function statusDot(status: string): string {
  return STATUS_DOT[status] ?? "unknown";
}
