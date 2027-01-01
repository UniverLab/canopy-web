// SPDX-License-Identifier: Apache-2.0
// The session list: a store fed by the sessions frame and the
// session_added / session_removed / exited events, plus the DOM renderer
// the Sessions route uses. An exited session keeps its row with a dead
// dot until the host removes it.

import { formatLastOutput, shortAge, statusDot, workdirBasename } from "./protocol.js";
import type { SessionItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import { sessionTitle } from "./titles.js";
import { takeSessionGoneNote } from "./session-gone.js";

// Whether the page is visible: a session attaches only while its route
// is mounted on a visible page, so a hidden tab streams nothing. True
// outside a DOM (workers, plain unit tests).
export function pageVisible(doc?: Document): boolean {
  const seen = doc ?? (typeof globalThis.document === "undefined" ? undefined : globalThis.document);
  if (!seen) {
    return true;
  }
  return seen.visibilityState === "visible";
}

export class SessionStore {
  private readonly items = new Map<string, SessionItem>();
  private readonly listeners = new Set<() => void>();
  // The host-reported exit code per exited session: the side column's
  // Error card reads "Exited with code N" from here. A fresh list
  // replaces the rows but keeps a code its own exited frame reported.
  private readonly exitCodes = new Map<string, number>();
  // False until the host's first sessions frame: an empty map before it
  // means "not heard yet", not "no sessions".
  private listed = false;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  replace(items: SessionItem[]): void {
    this.listed = true;
    this.items.clear();
    for (const item of items) {
      this.items.set(item.id, item);
    }
    for (const id of [...this.exitCodes.keys()]) {
      if (!this.items.has(id)) {
        this.exitCodes.delete(id);
      }
    }
    this.notify();
  }

  add(item: SessionItem): void {
    this.items.set(item.id, item);
    this.notify();
  }

  remove(id: string): void {
    this.exitCodes.delete(id);
    if (this.items.delete(id)) {
      this.notify();
    }
  }

  markExited(id: string, code?: number): void {
    if (code !== undefined) {
      this.exitCodes.set(id, code);
    }
    const item = this.items.get(id);
    if (item && item.status !== "exited") {
      this.items.set(id, { ...item, status: "exited" });
      this.notify();
    }
  }

  /** The host-reported exit code, or null when no exited frame named one. */
  exitCode(id: string): number | null {
    return this.exitCodes.get(id) ?? null;
  }

  loaded(): boolean {
    return this.listed;
  }

  get(id: string): SessionItem | null {
    return this.items.get(id) ?? null;
  }

  /** True when the session is on the host's list, or the list is not read yet. */
  isKnown(id: string): boolean {
    return !this.listed || this.items.has(id);
  }

  list(): SessionItem[] {
    return [...this.items.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get size(): number {
    return this.items.size;
  }
}

// The name the session view opens with: the store's row when it is there
// (exactly what the list renders), else the spawn's requested name while
// session_added is still in flight, else the id. The spawned frame lands
// before session_added, so the store is empty at creation time.
export function openSessionName(id: string, store: SessionStore, spawnName?: string | null): string {
  const item = store.get(id);
  if (item) {
    return item.name || item.id;
  }
  if (spawnName !== undefined && spawnName !== null && spawnName !== "") {
    return spawnName;
  }
  return id;
}

// The late session_added converges the open view in place: the store row
// wins, the title and header patch without a full render (which would
// drop the terminal). Returns the name to keep.
export function convergeOpenSessionName(
  root: HTMLElement,
  store: SessionStore,
  sessionId: string,
  current: string,
): string {
  const item = store.get(sessionId);
  if (!item) {
    return current;
  }
  const next = item.name || item.id;
  if (next === current) {
    return current;
  }
  document.title = sessionTitle(next);
  const title = root.querySelector(".session-title");
  if (title) {
    title.textContent = next;
  }
  return next;
}

export interface SessionListCallbacks {
  onOpen: (id: string) => void;
  onNew: () => void;
}

/** The shelf's share of the list: the one union row and its badge. */
export interface SessionListShelf {
  enabled: boolean;
  /** The unseen files on every shelf together. */
  unseen: number;
  onOpenShelf: () => void;
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// nowMs is injected so tests pin the relative times. The shelf argument
// stays for one release so old callers keep compiling, but the Files tab
// replaced the row and it is ignored. The guest list is the same rows with
// no New button: a guest joins what the owner granted, never spawns. The
// owner title stays off on the phone tab (the tab above already says
// Sessions) and reads on the computer Overview, where Overview holds both
// lists and each column needs its own title next to the Graphs one.
export function renderSessions(
  root: HTMLElement,
  items: SessionItem[],
  nowMs: number,
  callbacks: SessionListCallbacks,
  _shelf?: SessionListShelf,
  loaded = true,
  guest = false,
  ownerTitle = false,
): void {
  // On the computer Overview the rows wear the session rail's flat shape:
  // the status dot first, then the kind icon, then name and age. The
  // phone and guest lists keep the card rows above.
  const flat = ownerTitle && !guest;
  const row = (item: SessionItem): string => {
    const cliModel = [item.cli, item.model].filter((part) => part !== "").join(" · ");
    const base = workdirBasename(item.workdir);
    const sub = [cliModel, base].filter((part) => part !== "").join(" · ");
    // What the row is, at a glance: a dead session is the square the
    // kill left behind, an agent is the bot, a shell its own terminal.
    // The host's kind decides — never the cli heuristic — and anything
    // that is not a terminal reads as an agent, like the TUI's hub.
    const mark =
      statusDot(item.status) === "dead" ? "square" : item.kind === "terminal" ? "squareTerminal" : "bot";
    if (flat) {
      return (
        `<li><button type="button" class="session-row rail-row" data-session="${esc(item.id)}" data-listix="session:${esc(item.id)}">` +
        `<span class="dot dot-${esc(statusDot(item.status))}" title="${esc(item.status)}" aria-hidden="true"></span>` +
        `<span class="rail-kind session-kind" data-kind="${mark}" aria-hidden="true">${icon(mark)}</span>` +
        `<span class="session-name">${esc(item.name || item.id)}` +
        (sub === "" ? "" : ` <span class="session-sub">${esc(sub)}</span>`) +
        `</span>` +
        `<span class="session-age">${esc(shortAge(nowMs, item.lastOutputAt))}</span>` +
        `</button></li>`
      );
    }
    return (
      `<li><button type="button" class="session-row" data-session="${esc(item.id)}" data-listix="session:${esc(item.id)}">` +
      `<span class="session-kind" data-kind="${mark}" aria-hidden="true">${icon(mark)}</span>` +
      `<span class="dot dot-${esc(statusDot(item.status))}" title="${esc(item.status)}" aria-hidden="true"></span>` +
      `<span class="session-main"><span class="session-name">${esc(item.name || item.id)}</span>` +
      (sub === "" ? "" : `<span class="session-sub">${esc(sub)}</span>`) +
      `</span>` +
      `<span class="session-age">${esc(formatLastOutput(nowMs, item.lastOutputAt))}</span>` +
      `</button></li>`
    );
  };
  // Agents above terminals, each group in name order; every kind but
  // "terminal" belongs to Agents.
  const byName = (a: SessionItem, b: SessionItem): number => a.name.localeCompare(b.name);
  const agents = items.filter((item) => item.kind !== "terminal").sort(byName);
  const terminals = items.filter((item) => item.kind === "terminal").sort(byName);
  const group = (title: string, rows: SessionItem[]): string =>
    rows.length === 0
      ? ""
      : `<h3 class="session-group">${title}</h3>` +
        `<ul class="session-list" data-listix-root="sessions">${rows.map(row).join("")}</ul>`;
  const heading = guest ? `<h2>Shared sessions</h2>` : ownerTitle ? `<h2>Sessions</h2>` : "";
  const empty = loaded
    ? guest
      ? "No sessions shared with you."
      : "No sessions on this host."
    : "Connecting to the host…";
  // On the computer Overview New session is a row like the rail's own:
  // the first flat line of the list, never a button above it.
  const newRow = flat
      ? `<ul class="session-list" data-listix-root="sessions"><li><button type="button" id="session-new" class="session-row rail-row" data-listix="new">` +
        `<span class="rail-icon" aria-hidden="true">${icon("plus")}</span>` +
        `<span class="session-name">New session</span></button></li></ul>`
      : "";
  const newButton =
    guest || flat
      ? ""
      : `<button type="button" id="session-new">${icon("plus")}<span>New session</span></button>`;
  root.innerHTML =
    `<div class="sessions-head">${heading}${newButton}</div>` +
    takeSessionGoneNote() +
    newRow +
    (items.length === 0
      ? `<p class="empty">${empty}</p>`
      : `${group("Agents", agents)}${group("Terminals", terminals)}`);
  root.querySelector("#session-new")?.addEventListener("click", () => callbacks.onNew());
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-session]")) {
    button.addEventListener("click", () => {
      const id = button.getAttribute("data-session");
      if (id) {
        callbacks.onOpen(id);
      }
    });
  }
}
