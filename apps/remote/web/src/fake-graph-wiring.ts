// SPDX-License-Identifier: Apache-2.0
// The fake host's Graphs wiring, as the real entry point wires it: the
// graph store with its stored copy (a fixed fake user and host, so a
// reload paints the last visit's rows) and the list's sync dot. The
// hold and release hooks let Playwright hold back the replies.

import { graphCache } from "./graph-cache.js";
import { GraphStore } from "./graph-store.js";
import { GraphsSync } from "./graphs-sync.js";
import { patchSyncDot } from "./graphs-sync-dot.js";
import type { FakeGraphs, HeldKind } from "./fake-graphs.js";

export interface FakeGraphStoresDeps {
  send: (data: string) => boolean;
  root: HTMLElement;
  /** True while the Graphs list is on the screen. */
  onScreen: () => boolean;
}

/** The fake host's graph store and sync dot; the caller links them once the shell exists. */
export function createFakeGraphStores(deps: FakeGraphStoresDeps): { graphs: GraphStore; graphsSync: GraphsSync } {
  const graphsSync: GraphsSync = new GraphsSync({
    send: () => graphs.requestList(),
    onScreen: deps.onScreen,
    onChange: () => patchSyncDot(deps.root, graphsSync.view()),
  });
  const graphs = new GraphStore({
    send: deps.send,
    onListReply: () => graphsSync.reply(),
    onReset: () => graphsSync.reset(),
    cache: graphCache,
  });
  graphs.setScope({ uid: 1, host: "fake-host" });
  return { graphs, graphsSync };
}

/** The window hooks that hold back and release the graph replies. */
export function fakeGraphHooks(fakeGraphs: FakeGraphs): {
  graphHold: (kind: HeldKind, on: boolean) => void;
  graphRelease: () => void;
} {
  return {
    graphHold: (kind: HeldKind, on: boolean) => fakeGraphs.hold(kind, on),
    graphRelease: () => fakeGraphs.release(),
  };
}
