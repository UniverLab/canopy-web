// SPDX-License-Identifier: Apache-2.0
// The session pane's tactile loading hive: it holds the wait's real status
// as a quiet secondary line until the snapshot's terminal mounts over it.
import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle, HiveLoadingMode } from "./hive-loading.js";

/** A first attach shows no text until it has waited this long. */
const CONNECT_STATUS_DELAY_MS = 5000;

/** Owns the terminal pane's loading hive across attach/retry/snapshot. */
export class SessionLoadingHive {
  private hive: HiveLoadingHandle | null = null;
  private mode: HiveLoadingMode | null = null;

  mount(root: HTMLElement, mode: HiveLoadingMode, detail: string): void {
    const pane = root.querySelector<HTMLElement>("#term-pane");
    if (pane === null) {
      return;
    }
    this.hive?.destroy();
    this.hive = mountHiveLoading(pane, {
      initialStatus: detail,
      mode,
      statusDelayMs: mode === "connecting" ? CONNECT_STATUS_DELAY_MS : 0,
    });
    this.mode = mode;
  }

  setStatus(detail: string, root: HTMLElement): void {
    if (this.hive === null) {
      return;
    }
    if (detail.startsWith("retrying") && this.mode === "connecting") {
      this.mount(root, "retrying", detail);
      return;
    }
    this.hive.setStatus(detail);
  }

  drop(): void {
    this.hive?.dissolve();
    this.hive = null;
    this.mode = null;
  }
}
