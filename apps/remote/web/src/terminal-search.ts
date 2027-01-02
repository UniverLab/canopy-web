// SPDX-License-Identifier: Apache-2.0
// The computer layout's find in the terminal output: Ctrl+F opens a bar
// above the session view that counts the query's matches in the open
// terminal's buffer and steps the viewport through them. Enter steps
// forward, Shift+Enter steps back, Escape closes and returns to the
// terminal. The phone layout never mounts it.

import { icon } from "./icons-dom.js";

export class TerminalSearch {
  private panel: HTMLElement | null = null;
  private input: HTMLInputElement | null = null;
  private status: HTMLElement | null = null;
  private lines: string[] = [];
  private hits: number[] = [];
  private at = -1;

  constructor(
    private readonly root: ParentNode,
    private readonly textOf: () => string,
  ) {}

  /** True while the bar is mounted. */
  get isOpen(): boolean {
    return this.panel !== null && this.panel.isConnected;
  }

  /** Open the bar (or focus it) and count the current query. */
  open(): void {
    if (this.panel !== null && this.panel.isConnected) {
      this.input?.focus();
      this.refresh();
      return;
    }
    this.close();
    const scope = this.root instanceof Element ? this.root : null;
    const stage = scope?.querySelector<HTMLElement>(".term-stage");
    const panel = document.createElement("div");
    panel.className = "term-search";
    panel.setAttribute("data-term-search", "true");
    panel.setAttribute("role", "search");
    panel.innerHTML =
      `<input type="search" data-term-search-input aria-label="Search terminal output" ` +
      `placeholder="Search terminal output" autocomplete="off" spellcheck="false">` +
      `<span class="term-search-status" data-term-search-status role="status"></span>` +
      `<button type="button" data-term-search-prev aria-label="Previous match" title="Previous match">${icon("arrowUp")}</button>` +
      `<button type="button" data-term-search-next aria-label="Next match" title="Next match">${icon("arrowDown")}</button>` +
      `<button type="button" data-term-search-close aria-label="Close search" title="Close search (Escape)">${icon("x")}</button>`;
    (stage ?? scope ?? document.body).prepend(panel);
    this.panel = panel;
    this.input = panel.querySelector<HTMLInputElement>("[data-term-search-input]");
    this.status = panel.querySelector<HTMLElement>("[data-term-search-status]");
    this.input?.addEventListener("input", () => this.refresh());
    panel.addEventListener("keydown", (ev) => this.onKey(ev));
    panel.querySelector("[data-term-search-prev]")?.addEventListener("click", () => this.step(-1));
    panel.querySelector("[data-term-search-next]")?.addEventListener("click", () => this.step(1));
    panel.querySelector("[data-term-search-close]")?.addEventListener("click", () => this.close());
    this.input?.focus();
    this.refresh();
  }

  /** Close the bar and forget its matches. */
  close(): void {
    this.panel?.remove();
    this.panel = null;
    this.input = null;
    this.status = null;
    this.hits = [];
    this.at = -1;
  }

  /** Unmount for the shell's dispose. */
  dispose(): void {
    this.close();
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.close();
      if (this.root instanceof Element) {
        this.root.querySelector<HTMLElement>(".xterm-helper-textarea")?.focus();
      }
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      this.step(ev.shiftKey ? -1 : 1);
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      this.step(1);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      this.step(-1);
    }
  }

  /** Recount the matches for the input's query, keeping the current one. */
  private refresh(): void {
    const query = this.input?.value ?? "";
    this.lines = this.textOf().split("\n");
    this.hits = query === "" ? [] : this.findLines(this.lines, query);
    this.at = this.hits.length === 0 ? -1 : 0;
    this.paint();
    this.reveal();
  }

  private findLines(lines: string[], query: string): number[] {
    const needle = query.toLowerCase();
    const hits: number[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      if ((lines[index] ?? "").toLowerCase().includes(needle)) {
        hits.push(index);
      }
    }
    return hits;
  }

  private step(dir: 1 | -1): void {
    if (this.hits.length === 0) {
      return;
    }
    this.at = (this.at + dir + this.hits.length) % this.hits.length;
    this.paint();
    this.reveal();
  }

  private paint(): void {
    if (this.status === null) {
      return;
    }
    if ((this.input?.value ?? "") === "") {
      this.status.textContent = "";
    } else if (this.hits.length === 0) {
      this.status.textContent = "No matches";
    } else {
      this.status.textContent = `${this.at + 1} of ${this.hits.length}`;
    }
  }

  /** Bring the current match's line into the terminal's viewport. */
  private reveal(): void {
    const line = this.at >= 0 ? (this.hits[this.at] ?? null) : null;
    const scope = this.root instanceof Element ? this.root : null;
    const viewport = scope?.querySelector<HTMLElement>(".xterm-viewport");
    if (viewport === null || viewport === undefined || line === null) {
      return;
    }
    const max = viewport.scrollHeight - viewport.clientHeight;
    if (!(max > 0) || this.lines.length < 2) {
      viewport.scrollTop = viewport.scrollHeight;
      return;
    }
    viewport.scrollTop = Math.round((line / (this.lines.length - 1)) * max);
  }
}
