// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Single-file Worker: the pool loads this config, so tests speak to
      // the same code and bindings `wrangler deploy` will ship. It is the
      // production file minus [assets] — the pool serves no static folder.
      // Absolute: the pool resolves a relative path against the process
      // working directory, not this file.
      wrangler: {
        configPath: fileURLToPath(new URL("./wrangler.test.toml", import.meta.url)),
      },
    }),
  ],
  test: {
    include: ["apps/graphs/test/**/*.test.ts"],
  },
});
