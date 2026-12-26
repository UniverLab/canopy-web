// SPDX-License-Identifier: Apache-2.0
// The offline Files tab on the home's connecting stage: with no session list
// yet, offline and at least one cached file, one Files tab shows beside the
// hive. Pressing it hides the hive in place (never removed) and mounts the
// cached shelf page; pressing it again, or the connection returning, goes back.

import type { ShelfHandle } from "./shelf-controller.js";
import { loadOfflineShelf } from "./shelf-store.js";

/** The shelf handle, plus the offline hydrate the controller carries. */
export type OfflineShelf = ShelfHandle & {
  /** Load the cached offline shelf into the store (false when nothing is cached). */
  hydrateOffline?: () => boolean;
};

export interface OfflineFilesDeps {
  root: HTMLElement;
  shelf: OfflineShelf | null;
  /** True while no session list has arrived and none is shown. */
  connecting: () => boolean;
}

export class OfflineFiles {
  private readonly root: HTMLElement;
  private readonly shelf: OfflineShelf | null;
  private readonly connecting: () => boolean;
  private offline = false;
  /** The cached shelf is up in place of the hive. */
  private open = false;

  constructor(deps: OfflineFilesDeps) {
    this.root = deps.root;
    this.shelf = deps.shelf;
    this.connecting = deps.connecting;
  }

  /** Give up the selection for a full home render: true when Files was up. */
  takeSelected(): boolean {
    const was = this.open;
    this.open = false;
    return was;
  }

  /** Reconcile the Files tab with the connection state of the stage. */
  sync(offline: boolean): void {
    this.offline = offline;
    const slot = this.root.querySelector<HTMLElement>("#offline-files-tabs");
    if (slot === null) {
      return;
    }
    const show = offline && this.connecting() && loadOfflineShelf().items.length > 0;
    if (show) {
      if (slot.childElementCount === 0) {
        slot.innerHTML =
          `<div class="tab-switch" role="tablist" aria-label="Home"><button type="button" role="tab" data-tab="files" id="home-files-tab" aria-selected="false">Files</button></div>`;
        slot.querySelector("button")?.addEventListener("click", () => this.toggle());
      }
      return;
    }
    this.unselect();
    slot.replaceChildren();
  }

  /** A fresh stage paint: the tab is back, and Files stays up if it was. */
  refresh(): void {
    const was = this.takeSelected();
    this.sync(this.offline);
    if (was) {
      this.select();
    }
  }

  private toggle(): void {
    if (this.open) {
      this.unselect();
    } else {
      this.select();
    }
  }

  private select(): void {
    const host = this.root.querySelector<HTMLElement>("#offline-files-host");
    if (!this.shelf || host === null) {
      return;
    }
    // Online boots never hydrate the shelf store: the cache feeds it here.
    this.shelf.hydrateOffline?.();
    this.open = true;
    this.showPane(true);
    this.shelf.mountPage(host, () => null);
    this.shelf.setPageVisible(true);
  }

  private unselect(): void {
    this.open = false;
    this.shelf?.closePage();
    this.showPane(false);
  }

  /** The hive and the Files section trade places; the hive is only hidden. */
  private showPane(files: boolean): void {
    const hive = this.root.querySelector<HTMLElement>("#offline-hive");
    const pane = this.root.querySelector<HTMLElement>("#home-pane-files-offline");
    const tab = this.root.querySelector("#home-files-tab");
    if (hive !== null) {
      hive.hidden = files;
    }
    if (pane !== null) {
      pane.hidden = !files;
    }
    tab?.setAttribute("aria-selected", String(files));
  }
}
