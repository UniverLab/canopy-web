// SPDX-License-Identifier: Apache-2.0
// The one UniverLab footer the remote paints: the sign-in, pair and hosts
// screens, the sessions home (both tabs), the session view, the graph and
// SysInfo views, and every guest screen. One shared constant so the
// colophon stays byte-identical everywhere; the colophon itself lives in
// packages/look, and this app's styles.css dresses its link row (gap
// spacing, the palette link teal).
import { COLOPHON_LINKS, renderColophon } from "../../../../packages/look/colophon/footer.js";

export const REMOTE_FOOTER = renderColophon({
  product: "Canopy remote",
  exp: "EXP-001",
  links: COLOPHON_LINKS,
});
