// SPDX-License-Identifier: Apache-2.0
// The session menu: the hamburger at the top-left of the session view
// opens a left-anchored sheet with the host's sessions (the same rows the
// sessions list paints), the current one marked, a New session entry that
// opens the existing New dialog, and a Home entry that returns to the
// host's session list. Choosing a session switches through the router
// with no page load; the old session detaches first inside
// sessionRoute.open, the attach rule this app requires.

import { formatLastOutput, statusDot, workdirBasename } from "./protocol.js";
import type { SessionItem } from "./protocol.js";
import { icon } from "./icons-dom.js";
import { Sheet, esc } from "./sheet.js";

export interface SessionMenuCallbacks {
  onOpenSession: (id: string) => void;
  onLeaveSession: () => void;
  /** Open the existing New dialog (the shell's openNew). */
  onNew: () => void;
}

export interface SessionMenuSessions {
  list: () => SessionItem[];
}

export class SessionMenu {
  private readonly sessions: SessionMenuSessions;
  private readonly callbacks: SessionMenuCallbacks;
  private readonly sheet: Sheet;
  private root: HTMLElement | null = null;
  private currentId: string | null = null;
  private menuButton: Element | null = null;
  private readonly onMenuClick = (): void => this.open();

  constructor(sessions: SessionMenuSessions, callbacks: SessionMenuCallbacks) {
    this.sessions = sessions;
    this.callbacks = callbacks;
    this.sheet = new Sheet({ kind: "session-menu", title: "Sessions" }, () => this.close());
  }

  get isOpen(): boolean {
    return this.sheet.isOpen;
  }

  /**
   * Wire the hamburger the session route rendered. The shell may call this
   * again while the same view stays mounted, so keep one listener per button.
   */
  attach(root: HTMLElement, currentId: string | null): void {
    this.root = root;
    this.currentId = currentId;
    const button = root.querySelector("#session-menu");
    if (this.menuButton !== button) {
      this.menuButton?.removeEventListener("click", this.onMenuClick);
      button?.addEventListener("click", this.onMenuClick);
      this.menuButton = button;
    }
  }

  open(): void {
    const parent = this.root;
    if (parent === null || this.sheet.isOpen) {
      return;
    }
    const body = this.sheet.mount(parent);
    const items = this.sessions.list();
    const nowMs = Date.now();
    const rows = items.map((item) => this.row(item, nowMs)).join("");
    body.innerHTML =
      (items.length === 0
        ? `<p class="empty">No sessions on this host.</p>`
        : `<ul class="session-menu-list session-list">${rows}</ul>`) +
      `<div class="sheet-actions session-menu-actions">` +
      `<button type="button" class="secondary" id="session-menu-new">${icon("plus")}<span>New session</span></button>` +
      `<button type="button" class="secondary" id="session-menu-home">${icon("chevronLeft")}<span>Home</span></button>` +
      `</div>`;
    for (const button of body.querySelectorAll<HTMLButtonElement>("[data-session]")) {
      button.addEventListener("click", () => {
        const id = button.getAttribute("data-session");
        if (id) {
          // The shell's showSession repaints (no page load) and its
          // closeSheets closes this menu; close first so focus is already
          // home when the new view paints.
          this.close();
          this.callbacks.onOpenSession(id);
        }
      });
    }
    body.querySelector("#session-menu-new")?.addEventListener("click", () => {
      this.close();
      this.callbacks.onNew();
    });
    body.querySelector("#session-menu-home")?.addEventListener("click", () => {
      this.close();
      this.callbacks.onLeaveSession();
    });
  }

  close(): void {
    if (!this.sheet.isOpen) {
      return;
    }
    this.sheet.close();
    // The sheet restores whoever held focus when it mounted; a pointer
    // tap may have focused nothing, so land on the hamburger itself.
    const anchor = this.root?.querySelector<HTMLElement>("#session-menu");
    if (anchor !== undefined && anchor !== null && anchor.isConnected) {
      anchor.focus();
    }
  }

  private row(item: SessionItem, nowMs: number): string {
    const cliModel = [item.cli, item.model].filter((part) => part !== "").join(" · ");
    const base = workdirBasename(item.workdir);
    const sub = [cliModel, base].filter((part) => part !== "").join(" · ");
    // What the row is, at a glance: the same mark the sessions list
    // paints — a dead session is the square the kill left behind, an
    // agent the bot, a shell its own terminal.
    const mark =
      statusDot(item.status) === "dead" ? "square" : item.kind === "terminal" ? "squareTerminal" : "bot";
    const current = item.id === this.currentId ? ` aria-current="true"` : "";
    return (
      `<li><button type="button" class="session-row" data-session="${esc(item.id)}"${current}>` +
      `<span class="session-kind" data-kind="${mark}" aria-hidden="true">${icon(mark)}</span>` +
      `<span class="dot dot-${esc(statusDot(item.status))}" title="${esc(item.status)}" aria-hidden="true"></span>` +
      `<span class="session-main"><span class="session-name">${esc(item.name || item.id)}</span>` +
      (sub === "" ? "" : `<span class="session-sub">${esc(sub)}</span>`) +
      `</span>` +
      `<span class="session-age">${esc(formatLastOutput(nowMs, item.lastOutputAt))}</span>` +
      `</button></li>`
    );
  }
}
