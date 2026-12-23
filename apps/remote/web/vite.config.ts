// SPDX-License-Identifier: Apache-2.0
import { cpSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const PDFJS_PACKAGE = fileURLToPath(new URL("../../../node_modules/pdfjs-dist", import.meta.url));
/** The data pdf.js fetches by URL: character maps and the standard fonts. */
const PDFJS_DATA = ["cmaps", "standard_fonts"];

/**
 * pdf.js reads its character maps and standard fonts by URL, so the build
 * copies them beside the app (dist/pdfjs/) where the same origin serves them.
 */
function pdfjsData(): Plugin {
  let outDir = "";
  return {
    name: "canopy-pdfjs-data",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const dir of PDFJS_DATA) {
        cpSync(path.join(PDFJS_PACKAGE, dir), path.join(outDir, "pdfjs", dir), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [pdfjsData()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
