// SPDX-License-Identifier: Apache-2.0
import { execSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const PDFJS_PACKAGE = fileURLToPath(new URL("../../../node_modules/pdfjs-dist", import.meta.url));
/** The data pdf.js fetches by URL: character maps and the standard fonts. */
const PDFJS_DATA = ["cmaps", "standard_fonts"];

function resolveBuildId(): string {
  const env =
    process.env.CANOPY_BUILD_ID?.trim() ||
    process.env.CF_PAGES_COMMIT_SHA?.trim() ||
    process.env.GITHUB_SHA?.trim();
  if (env) {
    return env;
  }
  try {
    const sha = execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (sha) {
      return sha;
    }
  } catch {
    // Fallback when built outside a git checkout.
  }
  return String(Date.now());
}

const BUILD_ID = resolveBuildId();

/**
 * pdf.js reads its character maps and standard fonts by URL, so the build
 * copies them beside the app (dist/pdfjs/) where the same origin serves them.
 * Also emits version.json with the running build id for update checks.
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
      writeFileSync(path.join(outDir, "version.json"), `${JSON.stringify({ build: BUILD_ID })}\n`);
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  define: {
    __CANOPY_BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [pdfjsData()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // The computer layout rides one lazy chunk: the frame, the column,
        // the keys, the overview, the desktop settings and the bars only
        // a computer paints. desktop-lazy.ts is its only entry.
        manualChunks: (id) => {
          if (
            /(^|[\\/])(session-desktop|desktop-column-hooks|desktop-keys|desktop-key-gate|desktop-frame|desktop-overview|settings-keyboard|session-bar|terminal-search)\.ts$/.test(
              id,
            )
          ) {
            return "desktop";
          }
          return undefined;
        },
      },
    },
  },
});
