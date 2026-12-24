// SPDX-License-Identifier: Apache-2.0
// The graphs half of the session view's swipe panes, painted into its slot.
// The caller passes the slot; a missing slot paints nothing.

import { renderGraphsList, type GraphsListCallbacks } from "./graphs-list.js";
import type { GraphSummary } from "./protocol.js";

export interface PaneGraphsSource {
  list(): GraphSummary[];
  hasListed(): boolean;
}

export function paintSessionGraphs(
  slot: HTMLElement | null,
  source: PaneGraphsSource | null,
  callbacks: GraphsListCallbacks,
): void {
  if (!slot) {
    return;
  }
  renderGraphsList(slot, source?.list() ?? [], callbacks, source?.hasListed() ?? false);
}
