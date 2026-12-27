// SPDX-License-Identifier: Apache-2.0
// The viewer's wait for a file that is still downloading: the living
// honeycomb (hive-loading.ts, mode "download") fills with the real share of
// bytes, a small progress line says how much is left, and a failure stalls
// the comb under its message and a Retry. A file that is ready within
// WAIT_MS never shows the comb, so it never flashes.

import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";
import { formatBytes } from "./preview.js";
import type { ShelfItem } from "./protocol.js";

/** A file ready sooner than this never shows the honeycomb. */
export const WAIT_MS = 150;
/** The layer over the comb: the progress line and the failure with its Retry. */
const LAYER_CLASS = "viewer-download-layer";

type Ensure = (item: ShelfItem) => void;

/** One download's honeycomb, progress line and failure, on one viewer stage. */
export class ViewerDownload {
  private item: ShelfItem | null = null;
  private host: HTMLElement | null = null;
  private ensure: Ensure | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hive: HiveLoadingHandle | null = null;
  private box: HTMLElement | null = null;
  private line: HTMLElement | null = null;
  private got = 0;
  private failed = false;

  /**
   * A file that is not on the device yet: the comb appears after WAIT_MS
   * unless the file lands first. A second start for the same file is a no-op.
   */
  start(item: ShelfItem, host: HTMLElement, ensure: Ensure): void {
    if (this.item?.file_id === item.file_id) {
      return;
    }
    this.cancel();
    this.item = item;
    this.host = host;
    this.ensure = ensure;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.mount();
    }, WAIT_MS);
  }

  /** Bytes received so far (the count only rises). */
  progress(got: number): void {
    if (!this.item || this.failed) {
      return;
    }
    this.got = Math.max(this.got, got);
    if (this.hive) {
      this.paint();
    }
  }

  /** The file is here: the comb dissolves into it, and the wait is over. */
  done(): void {
    this.clearTimer();
    this.removeBox();
    this.hive?.dissolve();
    this.hive = null;
    this.forget();
  }

  /** The download will not finish: the comb stands still and dim, with the reason. */
  fail(text: string): void {
    if (!this.item || this.failed) {
      return;
    }
    this.clearTimer();
    this.failed = true;
    if (!this.hive) {
      this.mount();
    }
    this.hive?.stall();
    this.showFailure(text);
  }

  /** The viewer moved on or closed: everything this download put up goes. */
  cancel(): void {
    this.clearTimer();
    this.hive?.destroy();
    this.hive = null;
    this.removeBox();
    this.forget();
  }

  /** True for a pointer target on the honeycomb or its progress/retry layer. */
  owns(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(`.hive-loading, .${LAYER_CLASS}`) !== null;
  }

  private mount(): void {
    // A view already off the page never mounts: its timer may fire after close.
    if (!this.host || !this.item || !this.host.isConnected) {
      return;
    }
    this.hive = mountHiveLoading(this.host, { initialStatus: "", mode: "download" });
    this.box = document.createElement("div");
    this.box.className = LAYER_CLASS;
    this.line = document.createElement("p");
    this.line.className = "viewer-progress";
    this.line.setAttribute("role", "progressbar");
    this.line.setAttribute("aria-valuemin", "0");
    this.line.setAttribute("aria-valuemax", "100");
    this.box.append(this.line);
    this.host.append(this.box);
    this.paint();
  }

  /** The share and the small text: "P% · got of size", or bytes alone when the size is unknown. */
  private paint(): void {
    const item = this.item;
    if (!item || !this.line || !this.hive) {
      return;
    }
    const got = formatBytes(this.got);
    const total = formatBytes(item.size);
    if (item.size > 0) {
      const pct = Math.min(100, Math.floor((this.got * 100) / item.size));
      this.line.textContent = `${pct}% · ${got} of ${total}`;
      this.line.setAttribute("aria-valuenow", String(pct));
      this.hive.setFill(this.got / item.size);
    } else {
      this.line.textContent = got;
      this.line.removeAttribute("aria-valuenow");
    }
    this.line.setAttribute("aria-valuetext", this.line.textContent ?? "");
  }

  private showFailure(text: string): void {
    if (!this.box || !this.line) {
      return;
    }
    const message = document.createElement("p");
    message.className = "viewer-download-fail";
    message.textContent = text;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "viewer-retry";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => this.retry());
    this.line.hidden = true;
    this.box.append(message, retry);
  }

  /** Starts the same file again: a fresh comb after the wait, and a new request. */
  private retry(): void {
    const { item, host, ensure } = this;
    if (!item || !host || !ensure) {
      return;
    }
    this.cancel();
    this.start(item, host, ensure);
    ensure(item);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private removeBox(): void {
    this.box?.remove();
    this.box = null;
    this.line = null;
  }

  private forget(): void {
    this.item = null;
    this.host = null;
    this.ensure = null;
    this.got = 0;
    this.failed = false;
  }
}
