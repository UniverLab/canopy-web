// SPDX-License-Identifier: Apache-2.0
// The parts of a shelf download a lost connection cut short, kept so the
// next shelf_get can continue from the first missing part instead of the
// whole file. A kept entry only ever serves the same file: the identity is
// file_id plus name, mime, size and created_at, so a file that changed on
// the shelf is downloaded from the start.

import type { ShelfItem } from "./protocol.js";

/** One received part of a download, as the fetcher holds it. */
export interface KeptPart {
  part: number;
  data: Uint8Array;
}

/** What a resumed request carries: the part to ask for, and the parts kept. */
export interface ResumePoint {
  fromPart: number;
  parts: KeptPart[];
}

interface KeptDownload {
  item: ShelfItem;
  parts: KeptPart[];
}

/** True when both rows name the same bytes on the shelf. */
function sameFile(kept: ShelfItem, item: ShelfItem): boolean {
  return (
    kept.file_id === item.file_id &&
    kept.name === item.name &&
    kept.mime === item.mime &&
    kept.size === item.size &&
    kept.created_at === item.created_at
  );
}

/** True when the parts are exactly the indices 0..n-1, each once. */
function contiguousFromZero(parts: KeptPart[]): boolean {
  const indices = parts.map((entry) => entry.part).sort((a, b) => a - b);
  return indices.every((index, position) => index === position);
}

/** Partial downloads by file id. A take always removes the entry. */
export class PartialDownloads {
  private readonly entries = new Map<string, KeptDownload>();

  /** Keep the parts a transfer received; nothing to keep clears the entry. */
  keep(item: ShelfItem, parts: KeptPart[]): void {
    if (parts.length === 0) {
      this.entries.delete(item.file_id);
      return;
    }
    this.entries.set(item.file_id, { item, parts: [...parts] });
  }

  /**
   * The resume point for this file, or null when none applies: no kept
   * parts, a different file, or parts that are not 0..n-1. The entry is
   * removed either way, so a stale copy is never offered twice.
   */
  take(item: ShelfItem): ResumePoint | null {
    const kept = this.entries.get(item.file_id);
    if (!kept) {
      return null;
    }
    this.entries.delete(item.file_id);
    if (!sameFile(kept.item, item) || !contiguousFromZero(kept.parts)) {
      return null;
    }
    return { fromPart: kept.parts.length, parts: [...kept.parts] };
  }

  forget(fileId: string): void {
    this.entries.delete(fileId);
  }

  clear(): void {
    this.entries.clear();
  }
}
