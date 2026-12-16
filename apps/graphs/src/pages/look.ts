// SPDX-License-Identifier: Apache-2.0
/**
 * The catalogue's dress: the shared look kit of the Canopy page, worn as a
 * technical index instead of an editorial page.
 *
 * The kit (packages/look, copied to public/look by `npm run build:look`)
 * owns the tokens, the three self-hosted typefaces, the colophon and the
 * honeycomb background. This module only glues them to a server-rendered
 * string page: three stylesheet links, the honeycomb host inside the
 * header band, the bootstrap for `fondo.js` and the two inline scripts
 * (copy buttons, background mount). The page stylesheet itself lives in
 * `look-css.ts` and is re-exported here, so every existing import keeps
 * working.
 * No framework and no build step of its own: what this module returns is
 * what the page ships.
 *
 * Type roles: Sometype Mono is the UI face (labels, meta, buttons, tabs,
 * rows, the sheet), Old Standard TT only names documents (row titles, page
 * title), EB Garamond only sets README prose and descriptions.
 */
import { COPY_ARIA, COPY_BUTTON, COPY_DONE } from "./copy.js";
import { escapeHtml } from "./md.js";
import { iconSvg } from "../../../../packages/look/icon-svg.js";

/**
 * The kit's stylesheets, in load order: tokens first (the variables the
 * other two read), then the catalogue's warm neutral overrides, then the
 * faces, then the colophon. Each file lives in its own folder because
 * fonts.css resolves ./woff2 beside itself and the colophon's
 * frieze/seal resolve from /look/colophon/.
 */
export function lookLinks(): string {
  return [
    `<link rel="stylesheet" href="/look/tokens.css">`,
    `<link rel="stylesheet" href="/look/theme-warm.css">`,
    `<link rel="stylesheet" href="/look/fonts/fonts.css">`,
    `<link rel="stylesheet" href="/look/colophon/colophon.css">`,
    `<link rel="stylesheet" href="/look/banner/banner.css">`,
  ].join("\n");
}

/**
 * The honeycomb's host: it lives inside the header band and the background
 * bundle fills it. It is decoration, so it is hidden from assistive tech
 * and from the tab order; the canvas `fondo.js` appends inherits both.
 */
export function fondoHost(): string {
  return `<div class="fondo" id="fondo" aria-hidden="true"></div>`;
}

export { lookCss } from "./look-css.js";

/**
 * The background bootstrap, inline after `/look/fondo.js`: it mounts the
 * honeycomb on the host inside the header band with the kit's asset base.
 * It waits for DOMContentLoaded when the deferred bundle has not run yet,
 * so the order of the two script tags does not matter.
 */
export function fondoScript(): string {
  return (
    `(function(){` +
    `function start(){` +
    `var host=document.getElementById("fondo");` +
    `if(!host||!window.CanopyLook||!window.CanopyLook.mountCanopyBackground){return}` +
    `window.CanopyLook.mountCanopyBackground(host,"/look/fondo/assets/")` +
    `}` +
    `if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start)}else{start()}` +
    `})();`
  );
}

/**
 * The copy script, inline at the end of `<body>`: it hands the buttons to
 * the kit's `/look/icons.js` bundle (the copy morph), which installs one
 * delegated listener for every `.copy` button. The buttons stay plain,
 * focusable `type="button"` elements, so the keyboard reaches them for free.
 */
export function copyScript(): string {
  return (
    `(function(){` +
    `function start(){` +
    `if(window.CanopyIcons&&window.CanopyIcons.mountCopyButtons){window.CanopyIcons.mountCopyButtons(document)}` +
    `}` +
    `if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start)}else{start()}` +
    `})();`
  );
}

/**
 * One copy button for an install command: the copy icon (which morphs into
 * a check, see /look/icons.js) beside the word, and the word's swap. The
 * label stays the same for assistive tech throughout.
 */
export function copyButton(command: string): string {
  return (
    `<button type="button" class="copy" data-copy="${escapeHtml(command)}"` +
    ` data-label="${COPY_BUTTON}" data-done="${COPY_DONE}" aria-label="${COPY_ARIA}">` +
    `<span class="copy-icon" data-icon="copy">${iconSvg("copy")}</span>` +
    `<span class="copy-text">${COPY_BUTTON}</span>` +
    `</button>`
  );
}
