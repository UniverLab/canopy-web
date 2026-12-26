// SPDX-License-Identifier: Apache-2.0
// The graphs half of the session view's swipe panes, painted into its slot.
// The caller passes the slot; a missing slot paints nothing.

import { renderGraphsList, type GraphsListCallbacks } from "./graphs-list.js";
import { IDLE_SYNC_VIEW } from "./graphs-sync.js";
import type { SyncView } from "./graphs-sync.js";
import type { GraphSummary } from "./protocol.js";

export interface PaneGraphsSource {
  list(): GraphSummary[];
  hasListed(): boolean;
}

export function paintSessionGraphs(
  slot: HTMLElement | null,
  source: PaneGraphsSource | null,
  callbacks: GraphsListCallbacks,
  view: SyncView = IDLE_SYNC_VIEW,
): void {
  if (!slot) {
    return;
  }
  renderGraphsList(slot, source?.list() ?? [], callbacks, source?.hasListed() ?? false, view);
}
