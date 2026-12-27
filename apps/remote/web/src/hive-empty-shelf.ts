// SPDX-License-Identifier: Apache-2.0
// The empty shelf's comb, shared by the shelf page and the Files sheet: it
// mounts while the shelf has no file, and dissolves the moment one lands.
// Upload rows sit above it and do not dissolve it.
import { mountHiveLoading } from "./hive-loading.js";
import type { HiveLoadingHandle } from "./hive-loading.js";

export const EMPTY_SHELF_STATUS = "No files on this shelf yet.";

/** Mounts the comb in `host` while `none`, dissolves it otherwise; returns the handle to keep. */
export function syncEmptyShelfHive(
  current: HiveLoadingHandle | null,
  host: HTMLElement,
  none: boolean,
): HiveLoadingHandle | null {
  if (none && current === null) {
    return mountHiveLoading(host, { initialStatus: EMPTY_SHELF_STATUS, mode: "empty" });
  }
  if (!none && current !== null) {
    current.dissolve();
    return null;
  }
  return current;
}
