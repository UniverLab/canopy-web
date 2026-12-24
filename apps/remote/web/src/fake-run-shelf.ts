// SPDX-License-Identifier: Apache-2.0
// The two HTML files the run tests read from the smoke shelf, put there by
// the fake host when it opens with ?runfile=1: a page with scripts (run in
// the viewer's frame) and one without (no Run button). Sources in
// test/fixtures/run-html.ts.

import { LONG_PAGE_NAME, RUN_PROBE_HTML, RUN_PROBE_NAME, STILL_PAGE_HTML, STILL_PAGE_NAME } from "../test/fixtures/run-html.js";
import type { ShelfImage } from "../test/fixtures/shelf-images.js";

export type PutShelfFile = (image: ShelfImage, sessionId: string, from: string, ageMs: number) => unknown;

/** Puts the two run files on the smoke session's shelf, newest first. */
export function putRunShelfFiles(put: PutShelfFile): void {
  const html = (name: string, text: string, ageMs: number): void => {
    put(
      { name, mime: "text/html", caption: "a page for the run tests", bytes: new TextEncoder().encode(text) },
      "smoke",
      "muse",
      ageMs,
    );
  };
  html(RUN_PROBE_NAME, RUN_PROBE_HTML, 10_000);
  html(STILL_PAGE_NAME, STILL_PAGE_HTML, 20_000);
  html(LONG_PAGE_NAME, STILL_PAGE_HTML, 30_000);
}
