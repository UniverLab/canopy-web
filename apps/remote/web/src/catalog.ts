// SPDX-License-Identifier: Apache-2.0
// The host catalog as the shell sees it: clis, projects, presets and
// skills requested on connect and cached for the session. The router
// replaces it on a catalog frame, the shell clears it on a new host, and
// the open dialogs subscribe so their pickers fill in when it arrives.

import type { Catalog, CatalogCli, CatalogProject, CatalogPreset, CatalogSkill } from "./protocol.js";

export function emptyCatalog(): Catalog {
  return { clis: [], projects: [], presets: [], skills: [], stt: false };
}

export class CatalogStore {
  private catalog: Catalog = emptyCatalog();
  private installed: Set<string> | null = null;
  private loaded = false;
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  replace(catalog: Catalog): void {
    this.catalog = catalog;
    this.loaded = true;
    this.notify();
  }

  clear(): void {
    this.catalog = emptyCatalog();
    this.installed = null;
    this.loaded = false;
    this.notify();
  }

  /** The hello frame's installed harness ids; null when the host never said (an old host). */
  setInstalledHarnesses(harnesses: string[] | null): void {
    this.installed = harnesses === null ? null : new Set(harnesses);
    this.notify();
  }

  /**
   * The harnesses the New dialog may offer: the installed ones once the
   * host's hello names them, every catalog harness until then. A missing
   * harness never reaches the Create-then-error path.
   */
  get availableClis(): CatalogCli[] {
    const installed = this.installed;
    if (installed === null) {
      return this.catalog.clis;
    }
    return this.catalog.clis.filter((item) => installed.has(item.cli));
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  get clis(): CatalogCli[] {
    return this.catalog.clis;
  }

  get projects(): CatalogProject[] {
    return this.catalog.projects;
  }

  get presets(): CatalogPreset[] {
    return this.catalog.presets;
  }

  get skills(): CatalogSkill[] {
    return this.catalog.skills;
  }

  /** The single UI gate for dictation: only an explicit true from the host counts. */
  get stt(): boolean {
    return this.catalog.stt === true;
  }

  /** The quick prompts flag: the session view offers the Quick tool only when true. */
  get quickPrompts(): boolean {
    return this.catalog.quick_prompts === true;
  }

  snapshot(): Catalog {
    return this.catalog;
  }

  findCli(cli: string): CatalogCli | null {
    return this.catalog.clis.find((item) => item.cli === cli) ?? null;
  }

  findProject(name: string): CatalogProject | null {
    return this.catalog.projects.find((item) => item.name === name) ?? null;
  }

  findPreset(name: string): CatalogPreset | null {
    return this.catalog.presets.find((item) => item.name === name) ?? null;
  }
}
