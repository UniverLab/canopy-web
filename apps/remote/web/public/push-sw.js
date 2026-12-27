/* global self:readonly, URL:readonly */
// SPDX-License-Identifier: Apache-2.0
// The push worker: shows each notification and opens its graph. Push
// only — it caches nothing and intercepts no request, so a deployment is
// never hidden behind an old copy. The page registers this same script
// once per host under /push/<host id>/ because one registration holds one
// subscription, and each host signs its pushes with its own VAPID key.

"use strict";

const KINDS = new Set([
  "graph_completed",
  "graph_failed",
  "graph_blocked",
  "graph_approval",
  "file_received",
  "agent_message",
  "push_enabled",
]);

// A payload the worker cannot read yields null and the notification falls
// back to generic text. Every text is passed through as text, never HTML.
function readPayload(data) {
  if (data === null || typeof data !== "object") {
    return null;
  }
  if (data.v !== 1) {
    return null;
  }
  if (typeof data.kind !== "string" || !KINDS.has(data.kind)) {
    return null;
  }
  if (typeof data.title !== "string" || typeof data.body !== "string") {
    return null;
  }
  const graph = data.graph_id;
  const session = data.session_id;
  const file = data.file_id;
  for (const id of [graph, session, file]) {
    if (id !== undefined && id !== null && typeof id !== "string") {
      return null;
    }
  }
  return {
    kind: data.kind,
    title: data.title,
    body: data.body,
    graph_id: typeof graph === "string" && graph !== "" ? graph : null,
    session_id: typeof session === "string" && session !== "" ? session : null,
    file_id: typeof file === "string" && file !== "" ? file : null,
  };
}

self.addEventListener("push", (event) => {
  let payload = null;
  try {
    payload = readPayload(event.data ? event.data.json() : null);
  } catch {
    payload = null;
  }
  const title = payload ? payload.title || "Canopy" : "Canopy";
  const body = payload ? payload.body : "Something happened on your host.";
  const graphId = payload ? payload.graph_id : null;
  const sessionId = payload ? payload.session_id : null;
  const fileId = payload ? payload.file_id : null;
  // Notifications of different subjects never replace each other: a file
  // is its session and id, so two files of one session stay apart too.
  const fileSubject = [sessionId, fileId].filter((v) => typeof v === "string").join(":");
  const subject = graphId ?? (fileSubject === "" ? "host" : fileSubject);
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: payload ? `${payload.kind}:${subject}` : "canopy",
      data: { kind: payload ? payload.kind : null, graph_id: graphId, session_id: sessionId, file_id: fileId },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const graphId =
    event.notification.data && typeof event.notification.data.graph_id === "string"
      ? event.notification.data.graph_id
      : null;
  const data = event.notification.data ?? {};
  const sessionId = typeof data.session_id === "string" ? data.session_id : null;
  const fileId = typeof data.file_id === "string" ? data.file_id : null;
  // A file_received tap lands on that file in its session's Files; an
  // agent message lands on its session.
  let target = graphId ? `/?graph=${encodeURIComponent(graphId)}` : "/";
  if (fileId !== null) {
    const session = sessionId === null ? "" : `&session=${encodeURIComponent(sessionId)}`;
    target = `/?file=${encodeURIComponent(fileId)}${session}`;
  } else if (data.kind === "agent_message" && sessionId !== null) {
    target = `/?session=${encodeURIComponent(sessionId)}`;
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const origin = self.location.origin;
      for (const win of windows) {
        let same = false;
        try {
          same = new URL(win.url).origin === origin;
        } catch {
          same = false;
        }
        if (!same) {
          continue;
        }
        // The open remote takes the tap: land it on the graph when the
        // worker can, otherwise at least bring it forward.
        try {
          await win.navigate(target);
        } catch {
          // A client that refuses navigation still gets focused.
        }
        return win.focus();
      }
      return self.clients.openWindow(target);
    })(),
  );
});
