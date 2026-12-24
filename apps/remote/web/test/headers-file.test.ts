// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { SECURITY_HEADERS } from "../../worker/src/protocol.js";

/**
 * The static `_headers` file is the only thing decorating asset responses
 * (Cloudflare's assets binding honours it in dev and prod), so it must
 * carry exactly the same security headers as the Worker's own responses.
 * Single source of truth: the constants exported by worker/src/protocol.ts.
 */
describe("web/public/_headers", () => {
  const resolveFromRoot = (path: string): string =>
    isAbsolute(path) ? path : join(process.cwd(), path);

  const file = readFileSync(
    resolveFromRoot("apps/remote/web/public/_headers"),
    "utf8",
  );
  const blocks = file.trim().split("\n\n");
  const general = blocks.find((block) => block.split("\n")[0] === "/*")?.split("\n") ?? [];
  const runBlock = blocks.find((block) => block.split("\n")[0] === "/run/*")?.split("\n") ?? [];

  it("routes every path", () => {
    expect(general[0]).toBe("/*");
  });

  it("declares the exact CSP used by the Worker", () => {
    const csp = general.find((line) =>
      line.trim().toLowerCase().startsWith("content-security-policy:"),
    );
    expect(csp?.slice("  Content-Security-Policy:".length).trim()).toBe(
      SECURITY_HEADERS["content-security-policy"],
    );
  });

  it("declares Referrer-Policy and X-Content-Type-Options", () => {
    const names = general
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim().split(":")[0].toLowerCase());
    expect(names).toContain("referrer-policy");
    expect(names).toContain("x-content-type-options");
    expect(names).toHaveLength(3);
  });

  it("gives /run/ its own policy and detaches the general one", () => {
    expect(runBlock[0]).toBe("/run/*");
    expect(runBlock).toContain("  ! Content-Security-Policy");
    const csp = runBlock.find((line) => line.startsWith("  Content-Security-Policy:"));
    expect(csp?.slice("  Content-Security-Policy:".length).trim()).toBe(
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
        "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; " +
        "font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    );
  });
});
