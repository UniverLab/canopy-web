// SPDX-License-Identifier: Apache-2.0
// Pure helpers over a shelf_get transfer's parts: joined into one file in
// part order, and counted for the download's progress. No DOM, no state.

export interface PartEntry {
  part: number;
  data: Uint8Array;
}

/** Parts in part order, duplicates (a re-sent part) counted once. */
export function joinParts(parts: PartEntry[]): Uint8Array {
  const ordered = [...parts].sort((a, b) => a.part - b.part);
  const chunks: Uint8Array[] = [];
  let lastIndex = Number.NaN;
  let total = 0;
  for (const entry of ordered) {
    if (entry.part === lastIndex) {
      continue;
    }
    lastIndex = entry.part;
    chunks.push(entry.data);
    total += entry.data.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Bytes received so far: each part index counted once, as joinParts does. */
export function receivedBytes(parts: PartEntry[]): number {
  const seen = new Set<number>();
  let total = 0;
  for (const entry of parts) {
    if (seen.has(entry.part)) {
      continue;
    }
    seen.add(entry.part);
    total += entry.data.byteLength;
  }
  return total;
}
