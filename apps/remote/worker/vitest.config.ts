// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Test-only config without the [assets] binding: unit tests never
      // need a built ../web/dist. See wrangler.test.toml. The pool shares
      // one Miniflare per project, so the live tests use unique room names
      // instead of relying on isolated storage. Absolute: the pool resolves
      // a relative path against the process working directory, not this file.
      wrangler: {
        configPath: fileURLToPath(new URL("./wrangler.test.toml", import.meta.url)),
      },
    }),
  ],
  test: {
    include: ["apps/remote/worker/test/**/*.test.ts"],
  },
});
