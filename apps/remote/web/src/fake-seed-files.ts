// SPDX-License-Identifier: Apache-2.0
// Test-only shelf seeding behind ?files=N: N extra long-named text files
// on the smoke session, so the desktop panel tests can scroll a full
// list. The default list is untouched.
import type { ShelfItem } from "./protocol.js";
import type { ShelfImage } from "../test/fixtures/shelf-images.js";

export type SeedPutFile = (
  image: ShelfImage,
  sessionId: string | null,
  from: string,
  ageMs: number,
) => ShelfItem;

export function seedExtraShelfFiles(put: SeedPutFile, params: URLSearchParams): void {
  const extraFiles = Number.parseInt(params.get("files") ?? "", 10);
  if (!Number.isInteger(extraFiles) || extraFiles <= 0) {
    return;
  }
  for (let index = 0; index < Math.min(extraFiles, 60); index += 1) {
    const name = `a-very-long-file-name-that-keeps-going-${String(index).padStart(2, "0")}-notes.txt`;
    put(
      {
        name,
        mime: "text/plain",
        caption: `seeded file ${index + 1}`,
        bytes: new TextEncoder().encode(`seeded file ${index + 1}\n`),
      },
      "smoke",
      "muse",
      (index + 1) * 1_000,
    );
  }
}
