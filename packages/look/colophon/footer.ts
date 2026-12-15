// Ported from univerlab src/components/Footer.astro
// SPDX-License-Identifier: Apache-2.0
/**
 * The UniverLab colophon footer outside Astro: the engraved frieze band
 * with the lab's mark seal on its lower edge, the product line, the
 * links in columns and the credits. Pair with colophon.css; frieze images
 * resolve under /look/colophon/ once `npm run build:look` has copied the kit.
 */

const SAFE_HREF = /^(?:https?:\/\/|\/|#|\.\.?\/)/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeHref(href: string): string {
  return SAFE_HREF.test(href) ? href : "#";
}

function isExternal(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

/** One link in the colophon columns. */
export interface ColophonLink {
  label: string;
  href: string;
}

/** What the footer needs: the product, its experiment code, backlinks. */
export interface ColophonOptions {
  product: string;
  exp: string;
  links: ColophonLink[];
}

/** The lab's privacy and terms, in every colophon's UniverLab link group. */
const LEGAL: ColophonLink[] = [
  { label: "Privacy", href: "https://univerlab.org/privacy/" },
  { label: "Terms", href: "https://univerlab.org/terms/" },
];

/**
 * The one UniverLab link list graphs and remote share: the product's
 * Canopy landing, the lab's home and the source repository — the same
 * wording and link targets as the univerlab.org footer columns. Each app
 * passes this list (appending only its own pages, such as graphs'
 * Transparency) so the colophon stays byte-identical everywhere.
 */
export const COLOPHON_LINKS: ColophonLink[] = [
  { label: "Canopy", href: "https://univerlab.org/canopy/" },
  { label: "univerlab.org", href: "https://univerlab.org/" },
  { label: "Source", href: "https://github.com/UniverLab/canopy-web" },
];

/** The UniverLab isometric cube mark (24x24, three faces on the 500x500 grid). */
const MARK_FACES = [
  "M 251.99455,1.0024578 C 233.6105,1.0205149 215.23298,4.77841 201.15461,12.27261 L 62.446773,86.109209 C 34.29001,101.0976 34.314707,125.18721 62.505125,140.12071 l 138.631495,73.43557 c 9.29363,4.92317 20.4529,8.21882 32.24743,9.88749 -0.0475,-0.50849 -0.0716,-1.02097 -0.072,-1.5414 l 4e-5,-100.44132 c 0,-9.63459 8.33359,-17.38979 18.68679,-17.38978 10.35319,0 18.6868,7.75518 18.6868,17.38978 v 100.44133 c 1e-5,0.50806 -0.0232,1.00708 -0.0675,1.50379 11.79086,-1.69165 22.94235,-5.00882 32.22497,-9.95013 l 138.71228,-73.83661 c 28.1568,-14.9884 28.12759,-39.078 -0.0627,-54.011492 L 302.86591,12.172357 C 288.77066,4.7056021 270.37854,0.98455048 251.99455,1.0024578 Z",
  "m 486.78573,382.52546 c 9.07431,-14.87871 14.65054,-31.60228 14.61208,-46.69548 L 501.0191,187.12405 c -0.0769,-30.18638 -22.58948,-42.07793 -50.47699,-26.65974 l -137.13946,75.82292 c -9.19371,5.08296 -17.78983,12.47976 -25.18046,21.19488 0.4985,0.21302 0.98911,0.44681 1.47531,0.70396 l 93.81469,49.66496 c 8.999,4.76402 12.12181,15.33945 7.00249,23.71378 -5.11933,8.37436 -16.48356,11.28048 -25.48246,6.51648 l -93.81476,-49.66496 c -0.47454,-0.25121 -0.92927,-0.51657 -1.37129,-0.79807 -4.25016,10.37372 -6.66586,21.03404 -6.64053,30.98573 l 0.37656,148.70958 c 0.077,30.18636 22.59161,42.07428 50.47907,26.65617 l 137.13722,-75.81929 c 13.94376,-7.7091 26.51366,-20.74594 35.58724,-35.62499 z",
  "M 15.46545,382.52546 C 6.3911449,367.64675 0.81490318,350.92318 0.85336934,335.82998 L 1.2320814,187.12405 C 1.309014,156.93767 23.82154,145.04612 51.70906,160.46431 l 137.13943,75.82292 c 9.19373,5.08296 17.78984,12.47976 25.18046,21.19488 -0.49849,0.21302 -0.98908,0.44681 -1.47528,0.70396 l -93.81469,49.66496 c -8.99901,4.76402 -12.12182,15.33945 -7.0025,23.71378 5.11933,8.37436 16.48354,11.28048 25.48248,6.51648 l 93.81471,-49.66496 c 0.47454,-0.25121 0.9293,-0.51657 1.37133,-0.79807 4.25014,10.37372 6.66582,21.03404 6.64051,30.98573 l -0.37656,148.70958 c -0.077,30.18636 -22.59161,42.07428 -50.47907,26.65617 L 51.05267,418.15045 C 37.10892,410.44135 24.539015,397.40451 15.46545,382.52546 Z",
];

function renderMarkSvg(): string {
  const paths = MARK_FACES.map((d) => `<path d="${d}"/>`).join("");
  return `<svg width="24" height="24" viewBox="0 0 500 500" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${paths}</svg>`;
}

/**
 * Render the footer HTML. Labels, product and experiment are escaped;
 * absolute links open in a new tab, as on univerlab.org; anything that is
 * not an http(s), root-relative, fragment or relative link degrades to #.
 */
export function renderColophon(opts: ColophonOptions): string {
  const product = escapeHtml(opts.product);
  const exp = escapeHtml(opts.exp);
  const all = [...opts.links, ...LEGAL];
  const items = all
    .map((link) => {
      const href = safeHref(link.href);
      const external = isExternal(href) ? ` target="_blank" rel="noopener noreferrer"` : ``;
      const anchor = `<a href="${escapeHtml(href)}"${external}>${escapeHtml(link.label)}</a>`;
      return `      ${anchor}`;
    })
    .join("\n");
  return [
    `<footer class="look-colophon">`,
    `  <div class="frieze">`,
    `    <picture class="colophon-band" aria-hidden="true">`,
    `      <source type="image/avif" srcset="/look/colophon/frieze-960.avif 960w, /look/colophon/frieze-1920.avif 1920w" sizes="100vw">`,
    `      <img src="/look/colophon/frieze-1920.webp" srcset="/look/colophon/frieze-960.webp 960w, /look/colophon/frieze-1920.webp 1920w" sizes="100vw" width="1920" height="608" alt="" loading="lazy" decoding="async">`,
    `    </picture>`,
    `    <a class="seal" href="https://github.com/UniverLab/univerlab" target="_blank" rel="noopener noreferrer" aria-label="UniverLab website repository">${renderMarkSvg()}</a>`,
    `  </div>`,
    `  <div class="colophon-content colophon">`,
    `    <div class="colophon-brand">`,
    `      <p class="colophon-title">${product}</p>`,
    `      <p class="colophon-sub">Part of UniverLab · ${exp} ${product}</p>`,
    `    </div>`,
    `    <nav class="colophon-col" aria-label="UniverLab">`,
    `      <p class="colophon-label foot-head">UniverLab</p>`,
    items,
    `    </nav>`,
    `    <p class="colophon-credits small">`,
    `      <span>Artifact conceived and forged at <a href="https://univerlab.org" target="_blank" rel="noopener noreferrer">UniverLab</a></span>`,
    `    </p>`,
    `  </div>`,
    `</footer>`,
    ``,
  ].join("\n");
}
