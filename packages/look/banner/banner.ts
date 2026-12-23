// Ported from harness-canopy src/shared/banner.rs (BANNER, BANNER_GRADIENT, gradient_rgb)
// SPDX-License-Identifier: Apache-2.0
/**
 * The house banner: Canopy in the DOS Rebel figlet font, one colour per
 * line over the TUI's five-stop Canopy teal scale, light at the top to
 * dark at the bottom, ported from `banner.rs` (`BANNER_GRADIENT`). The
 * ten art lines are byte-identical to the `BANNER` block `banner.rs`
 * prints — trailing spaces included, never retyped.
 * Pair with banner.css; `npm run build:look` copies both into the apps.
 *
 * The header banners below are the same font rendered once with
 * figlet@1.5.0 (`textSync(word, { font: "DOS Rebel" })`), proven against
 * the canopy block (lines 1-9 reproduce byte-identical) and committed as
 * static art — no runtime figlet.
 */

/** The ten DOS Rebel art lines, exactly as `banner.rs` prints them. */
export const BANNER_LINES: readonly string[] = [
  "                                                     ",
  "  ██████   ██████   ████████    ██████  ████████  █████ ████",
  " ███░░███ ░░░░░███ ░░███░░███  ███░░███░░███░░███░░███ ░███ ",
  "░███ ░░░   ███████  ░███ ░███ ░███ ░███ ░███ ░███ ░███ ░███ ",
  "░███  ███ ███░░███  ░███ ░███ ░███ ░███ ░███ ░███ ░███ ░███ ",
  "░░██████ ░░████████ ████ █████░░██████  ░███████  ░░███████ ",
  " ░░░░░░   ░░░░░░░░ ░░░░ ░░░░░  ░░░░░░   ░███░░░    ░░░░░███ ",
  "                                        ░███       ███ ░███ ",
  "                                        █████     ░░██████  ",
  "                                       ░░░░░       ░░░░░░   ",
];

/**
 * The two header banners: "graphs" and "remote" in DOS Rebel, eleven
 * lines each, byte-identical to the generator — trailing spaces
 * included. Every graphs line carries ink; the remote's three trailing
 * blanks keep both headers on the one scale in banner.css.
 */
export const GRAPHS_BANNER_LINES: readonly string[] = [
  "                                        █████             ",
  "                                       ░░███              ",
  "  ███████ ████████   ██████   ████████  ░███████    █████ ",
  " ███░░███░░███░░███ ░░░░░███ ░░███░░███ ░███░░███  ███░░  ",
  "░███ ░███ ░███ ░░░   ███████  ░███ ░███ ░███ ░███ ░░█████ ",
  "░███ ░███ ░███      ███░░███  ░███ ░███ ░███ ░███  ░░░░███",
  "░░███████ █████    ░░████████ ░███████  ████ █████ ██████ ",
  " ░░░░░███░░░░░      ░░░░░░░░  ░███░░░  ░░░░ ░░░░░ ░░░░░░  ",
  " ███ ░███                     ░███                        ",
  "░░██████                      █████                       ",
  " ░░░░░░                      ░░░░░                        ",
];

export const REMOTE_BANNER_LINES: readonly string[] = [
  "                                              █████            ",
  "                                             ░░███             ",
  " ████████   ██████  █████████████    ██████  ███████    ██████ ",
  "░░███░░███ ███░░███░░███░░███░░███  ███░░███░░░███░    ███░░███",
  " ░███ ░░░ ░███████  ░███ ░███ ░███ ░███ ░███  ░███    ░███████ ",
  " ░███     ░███░░░   ░███ ░███ ░███ ░███ ░███  ░███ ███░███░░░  ",
  " █████    ░░██████  █████░███ █████░░██████   ░░█████ ░░██████ ",
  "░░░░░      ░░░░░░  ░░░░░ ░░░ ░░░░░  ░░░░░░     ░░░░░   ░░░░░░  ",
  "                                                               ",
  "                                                               ",
  "                                                               ",
];

/**
 * The TUI's Canopy teal scale as `banner.rs` paints the banner: the five
 * legible stops, light at the top to dark at the bottom. `#003330` (the
 * darkest scale stop) is excluded: it is a background tone only, never
 * banner ink.
 */
export const BANNER_GRADIENT: readonly string[] = [
  "#52fff6",
  "#1ffff3",
  "#00e0d4",
  "#00a9a0",
  "#006661",
];

/**
 * The colour of art line `index` in a `count`-line banner: an exact port
 * of `banner.rs` `gradient_rgb` — `round(index / max(1, count) * 4)`
 * over the five stops, clamped to the last — so the ten-line canopy
 * banner runs stops [0,0,1,1,2,2,2,3,3,4] and the eleven-line headers
 * [0,0,1,1,1,2,2,3,3,3,4]. The default count is the house banner's ten
 * lines, spelled as a number rather than `BANNER_LINES.length` so an app
 * that never draws the house banner tree-shakes its art out of its
 * bundle.
 */
export function bannerColor(index: number, count = 10): string {
  const last = BANNER_GRADIENT.length - 1;
  const stop = Math.min(last, Math.round((index / Math.max(1, count)) * last));
  return BANNER_GRADIENT[stop] ?? "#52fff6";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Draw art lines as one inline SVG on a fixed cell grid — one terminal
 * cell per character, 1 wide and 2 tall like the TUI's own cells, `█` a
 * full cell, `░` the same fill at 35% opacity (the TUI's shade), a space
 * nothing — so the banner never depends on a font: no fallback advances,
 * no line box, no gaps between rows. Adjacent cells of one kind merge
 * into one rect, which keeps the graphs banner under 6 KB. Each line is
 * a `<g class="look-banner-line">` filled with its `BANNER_GRADIENT`
 * stop, as a presentation attribute: presentation attributes sit outside
 * the style directives entirely, so the ink survives whatever the relay's
 * CSP allows xterm. The class and the accessible name are the caller's
 * own constants; an unnamed art is decorative and hidden from assistive
 * tech. banner.css sizes the SVG; `viewBox` keeps the 1:2 cells.
 */
export function bannerSvg(lines: readonly string[], className: string, label?: string): string {
  const width = Math.max(1, ...lines.map((line) => line.length));
  const height = (lines.length || 1) * 2;
  const art = lines
    .map((line, y) => {
      // Runs only: a replace would leave the art's own spaces behind as
      // text nodes between the rects, so the matches build the row alone.
      let rects = "";
      for (const run of line.matchAll(/█+|░+/g)) {
        rects +=
          `<rect x="${run.index}" y="${y * 2}" width="${run[0].length}" height="2"` +
          `${run[0][0] === "░" ? ' fill-opacity=".35"' : ""}/>`;
      }
      return `<g class="look-banner-line" fill="${bannerColor(y, lines.length)}">${rects}</g>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges" class="${className}"${label === undefined ? ` aria-hidden="true"` : ` role="img" aria-label="${label}"`}>${art}</svg>`;
}

/** The apps that wear the banner: the word under the art. */
export type BannerApp = "remote" | "graphs";

/**
 * Render the banner: the ten art lines as an SVG hidden from assistive
 * tech, a visually hidden "Canopy" for readers, and the app name in the
 * mono face, as the TUI prints its title. banner.css paints the app word
 * (`#52fff6`, the lightest teal stop); no style attribute, so the
 * remote's CSP stays happy.
 */
export function renderBanner(app: BannerApp): string {
  return [
    `<div class="look-banner">`,
    bannerSvg(BANNER_LINES, "look-banner-art"),
    `<span class="look-banner-vh">Canopy</span>`,
    `<p class="look-banner-app">${escapeHtml(app)}</p>`,
    `</div>`,
    ``,
  ].join("\n");
}

/**
 * Render the header banner: the app's own DOS Rebel art as an SVG with
 * the app's accessible name, one `<g class="look-banner-line">` per line.
 * banner.css sets each class's width (160 px tall on desktop, 96 px on a
 * phone) and keeps the 1:2 terminal cells; the wrapping link or button
 * carries the home label. An app that needs only its own art (the remote, whose
 * bundle budget is tight) can call `bannerSvg` with its lines directly:
 * anything this function references ships in the importing bundle.
 */
export function renderHeaderBanner(app: BannerApp): string {
  const lines = app === "graphs" ? GRAPHS_BANNER_LINES : REMOTE_BANNER_LINES;
  return bannerSvg(lines, `look-banner-header look-banner-header-${app}`, `Canopy ${app}`);
}

/**
 * The word "remote" in pixels, under the "canopy" art and left of the p's
 * descender: `[x, y, width, height, fill]` on the banner's cell grid (one
 * cell 1 wide, 2 tall), taken from the prototype's pixel banner.
 */
export const REMOTE_WORD_RECTS: readonly (readonly [number, number, number, number, string])[] = [
  [5, 15.5, 0.75, 0.75, "#52fff6"], [6.5, 15.5, 1.5, 0.75, "#52fff6"],
  [5, 16.25, 1.5, 0.75, "#1ffff3"], [5, 17, 0.75, 0.75, "#1ffff3"],
  [5, 17.75, 0.75, 0.75, "#00e0d4"], [5, 18.5, 0.75, 0.75, "#00e0d4"],
  [9.5, 15.5, 1.5, 0.75, "#52fff6"], [8.75, 16.25, 0.75, 0.75, "#1ffff3"],
  [11, 16.25, 0.75, 0.75, "#1ffff3"], [8.75, 17, 3, 0.75, "#1ffff3"],
  [8.75, 17.75, 0.75, 0.75, "#00e0d4"], [9.5, 18.5, 2.25, 0.75, "#00e0d4"],
  [12.5, 15.5, 3, 0.75, "#52fff6"], [12.5, 16.25, 0.75, 0.75, "#1ffff3"],
  [14, 16.25, 0.75, 0.75, "#1ffff3"], [15.5, 16.25, 0.75, 0.75, "#1ffff3"],
  [12.5, 17, 0.75, 0.75, "#1ffff3"], [14, 17, 0.75, 0.75, "#1ffff3"],
  [15.5, 17, 0.75, 0.75, "#1ffff3"], [12.5, 17.75, 0.75, 0.75, "#00e0d4"],
  [14, 17.75, 0.75, 0.75, "#00e0d4"], [15.5, 17.75, 0.75, 0.75, "#00e0d4"],
  [12.5, 18.5, 0.75, 0.75, "#00e0d4"], [14, 18.5, 0.75, 0.75, "#00e0d4"],
  [15.5, 18.5, 0.75, 0.75, "#00e0d4"], [17.75, 15.5, 1.5, 0.75, "#52fff6"],
  [17, 16.25, 0.75, 0.75, "#1ffff3"], [19.25, 16.25, 0.75, 0.75, "#1ffff3"],
  [17, 17, 0.75, 0.75, "#1ffff3"], [19.25, 17, 0.75, 0.75, "#1ffff3"],
  [17, 17.75, 0.75, 0.75, "#00e0d4"], [19.25, 17.75, 0.75, 0.75, "#00e0d4"],
  [17.75, 18.5, 1.5, 0.75, "#00e0d4"], [21.5, 15.5, 0.75, 0.75, "#52fff6"],
  [20.75, 16.25, 2.25, 0.75, "#1ffff3"], [21.5, 17, 0.75, 0.75, "#1ffff3"],
  [21.5, 17.75, 0.75, 0.75, "#00e0d4"], [22.25, 18.5, 1.5, 0.75, "#00e0d4"],
  [25.25, 15.5, 1.5, 0.75, "#52fff6"], [24.5, 16.25, 0.75, 0.75, "#1ffff3"],
  [26.75, 16.25, 0.75, 0.75, "#1ffff3"], [24.5, 17, 3, 0.75, "#1ffff3"],
  [24.5, 17.75, 0.75, 0.75, "#00e0d4"], [25.25, 18.5, 2.25, 0.75, "#00e0d4"],
];

/** The "remote" pixel word as SVG rects, appended to the canopy art. */
function remoteWordSvg(): string {
  return REMOTE_WORD_RECTS.map(
    ([x, y, width, height, fill]) =>
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"/>`,
  ).join("");
}

/**
 * Render the remote app's header banner: Canopy's 10-line DOS Rebel SVG with
 * the pixel word "remote" drawn into the same SVG, hidden from assistive
 * tech, and a visually hidden "Canopy Remote" label.
 */
export function renderRemoteHomeBanner(): string {
  const art = bannerSvg(BANNER_LINES, "look-banner-header look-banner-header-canopy").replace(
    "</svg>",
    `<g class="look-banner-remote">${remoteWordSvg()}</g></svg>`,
  );
  return `<span class="brand-banner-col">${art}<span class="look-banner-vh">Canopy Remote</span></span>`;
}
