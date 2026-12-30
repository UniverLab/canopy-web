// SPDX-License-Identifier: Apache-2.0
// Test-only graph control behind fake.html (served by vite dev, never
// built): the hello features the fake greets with, and the Playwright
// hook that sends graph_control for the watched graph straight at the
// host, the way the view's button does. Split out of fake-host.ts to
// keep the fake entry a readable size.

import { buildGraphControl, newReqId } from "./protocol.js";
import type { GraphControlAction } from "./protocol.js";

/**
 * The hello's feature list: the shelf always, the upload half unless
 * ?upload=off, graph_control unless ?controls=off, session_resume unless
 * ?resume=off, dir_list unless ?dirs=off, the tunnel unless ?tunnel=off
 * and push_kinds unless ?push_kinds=off greet like an older host —
 * each view or dialog then shows nothing of the missing feature.
 */
export function fakeHelloFeatures(search: string): string[] {
  const params = new URLSearchParams(search);
  return [
    "shelf",
    ...(params.get("upload") === "off" ? [] : ["shelf_upload"]),
    ...(params.get("controls") === "off" ? [] : ["graph_control"]),
    ...(params.get("resume") === "off" ? [] : ["session_resume"]),
    ...(params.get("dirs") === "off" ? [] : ["dir_list"]),
    ...(params.get("tunnel") === "off" ? [] : ["tunnel"]),
    ...(params.get("push") === "off" ? [] : ["push"]),
    ...(params.get("push_kinds") === "off" ? [] : ["push_kinds"]),
    ...(params.get("notifications") === "off" ? [] : ["notifications"]),
  ];
}

/** The __fake.graphControl hook: one raw control for the watched graph. */
export function createFakeControl(
  send: (data: string) => boolean,
  watchedId: () => string | null,
): (action: GraphControlAction) => void {
  return (action: GraphControlAction) => {
    const id = watchedId();
    if (id !== null) {
      send(buildGraphControl(newReqId(), id, action));
    }
  };
}
