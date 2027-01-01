// SPDX-License-Identifier: Apache-2.0
// The Prompt Builder's composer state: one free-text draft plus the raw
// flag, persisted across sheet closes until it is sent. Split out of
// builder.ts to keep the sheet a readable size. Every storage access is
// wrapped: a browser that denies sessionStorage must not break the sheet.

/** The composer draft: the text as typed and whether it sends raw. */
export interface ComposerDraft {
  text: string;
  raw: boolean;
}

export const COMPOSER_STORAGE_KEY = "canopy.remote.builder-composer.v1";

/** Raw takes a single line: no newlines and something besides blank. */
export function isSingleLine(text: string): boolean {
  return !/[\r\n]/.test(text) && text.trim() !== "";
}

export function emptyComposer(): ComposerDraft {
  return { text: "", raw: false };
}

export interface ComposerStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function defaultStorage(): ComposerStorage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function resolveStorage(storage: ComposerStorage | null | undefined): ComposerStorage | null {
  return storage === undefined ? defaultStorage() : storage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseStoredComposer(raw: string | null): ComposerDraft | null {
  if (raw === null || raw === "") {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.text !== "string") {
    return null;
  }
  return { text: value.text, raw: value.raw === true };
}

// The stored text itself, for callers that must tell "no draft" from an
// unreadable one. Null when nothing is stored or storage is denied.
export function readRawComposer(storage?: ComposerStorage | null): string | null {
  const store = resolveStorage(storage);
  if (!store) {
    return null;
  }
  try {
    return store.getItem(COMPOSER_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function loadComposer(storage?: ComposerStorage | null): ComposerDraft {
  const store = resolveStorage(storage);
  if (!store) {
    return emptyComposer();
  }
  try {
    return parseStoredComposer(store.getItem(COMPOSER_STORAGE_KEY)) ?? emptyComposer();
  } catch {
    return emptyComposer();
  }
}

let onChange: (() => void) | null = null;

export function onComposerChange(listener: () => void): () => void {
  onChange = listener;
  return () => {
    if (onChange === listener) {
      onChange = null;
    }
  };
}

export function saveComposer(draft: ComposerDraft, storage?: ComposerStorage | null): void {
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(COMPOSER_STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // Storage unavailable or full: the in-memory draft is still the truth.
    }
  }
  onChange?.();
}

export function clearComposer(storage?: ComposerStorage | null): void {
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.removeItem(COMPOSER_STORAGE_KEY);
    } catch {
      // Nothing to recover from.
    }
  }
  onChange?.();
}
