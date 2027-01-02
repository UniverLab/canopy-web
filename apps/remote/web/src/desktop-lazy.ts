// SPDX-License-Identifier: Apache-2.0
// The computer layout's only entry: one loader for the frame, the column,
// the keyboard, the overview and the desktop Settings, so a phone or a
// guest never requests them. One loader, one chunk, one fetch.

import type { createDesktopColumn } from "./desktop-column-hooks.js";
import type { wireDesktopKeys } from "./desktop-keys.js";
import type { renderDesktopColumn, wireDesktopColumn } from "./desktop-frame.js";
import type {
  desktopOverviewShell,
  overviewColumnHtml,
  paintOverviewColumn,
  secondaryColumnHtml,
  wireOverviewColumn,
  wireSecondaryColumn,
} from "./desktop-overview.js";
import type { renderKeyboardSection } from "./settings-keyboard.js";

/** Only the computer chunk ships this; built at runtime so the main bundle never holds the literal. */
export const DESKTOP_MARKER = ["column", "collapsed"].join("-");

/** Everything the computer chunk carries, resolved through one loader. */
export interface DesktopApi {
  SessionDesktop: typeof import("./session-desktop.js").SessionDesktop;
  createDesktopColumn: typeof createDesktopColumn;
  wireDesktopKeys: typeof wireDesktopKeys;
  renderDesktopColumn: typeof renderDesktopColumn;
  wireDesktopColumn: typeof wireDesktopColumn;
  desktopOverviewShell: typeof desktopOverviewShell;
  overviewColumnHtml: typeof overviewColumnHtml;
  paintOverviewColumn: typeof paintOverviewColumn;
  secondaryColumnHtml: typeof secondaryColumnHtml;
  wireOverviewColumn: typeof wireOverviewColumn;
  wireSecondaryColumn: typeof wireSecondaryColumn;
  renderKeyboardSection: typeof renderKeyboardSection;
}

let cached: Promise<DesktopApi> | null = null;

/** Fetch the computer chunk once; every caller shares the one promise. */
export function loadDesktop(): Promise<DesktopApi> {
  if (cached === null) {
    cached = Promise.all([
      import("./session-desktop.js"),
      import("./desktop-column-hooks.js"),
      import("./desktop-keys.js"),
      import("./desktop-frame.js"),
      import("./desktop-overview.js"),
      import("./settings-keyboard.js"),
      import("./desktop-frame.css"),
      import("./session-desktop.css"),
      import("./home-desktop.css"),
      import("./settings-desktop.css"),
      import("./session-bar.css"),
    ]).then(
      ([sessionDesktop, columnHooks, keys, frame, overview, keyboard]): DesktopApi => ({
        SessionDesktop: sessionDesktop.SessionDesktop,
        createDesktopColumn: columnHooks.createDesktopColumn,
        wireDesktopKeys: keys.wireDesktopKeys,
        renderDesktopColumn: frame.renderDesktopColumn,
        wireDesktopColumn: frame.wireDesktopColumn,
        desktopOverviewShell: overview.desktopOverviewShell,
        overviewColumnHtml: overview.overviewColumnHtml,
        paintOverviewColumn: overview.paintOverviewColumn,
        secondaryColumnHtml: overview.secondaryColumnHtml,
        wireOverviewColumn: overview.wireOverviewColumn,
        wireSecondaryColumn: overview.wireSecondaryColumn,
        renderKeyboardSection: keyboard.renderKeyboardSection,
      }),
    );
  }
  return cached;
}

/** Run with the computer chunk, loading it first on first use. */
export function withDesktop(fn: (api: DesktopApi) => void): void {
  void loadDesktop().then(fn, () => {
    // The chunk failed: the skeleton and the phone layout stay.
  });
}

/** The side column's skeleton: empty, holding the frame's space from the
 * first paint until hydration fills it. */
export function columnSkeletonHtml(): string {
  return `<nav class="desktop-column" aria-busy="true" aria-label="Sections and sessions"></nav>`;
}

/** The session rail's skeleton, shaped like the chrome's own rail so its mount completes it. */
export function paintSessionRailSkeleton(root: ParentNode): void {
  const main = root.querySelector<HTMLElement>("#swipe-session-view");
  if (!main || main.querySelector(":scope > .rail")) {
    return;
  }
  const rail = document.createElement("aside");
  rail.className = "rail";
  rail.innerHTML = columnSkeletonHtml();
  main.prepend(rail);
}
