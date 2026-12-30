// SPDX-License-Identifier: Apache-2.0
// The door check: what each pathname means, and that an unknown one is
// sent home by a single replaceState — same document, no navigation —
// while the app's own routes, the editor chunk and the guest links are
// left exactly as they came.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyEntryPath,
  homeHref,
  redirectUnknownRoute,
  rememberOwnerPairReturn,
  resumeOwnerPairReturn,
  OWNER_PAIR_RETURN_KEY,
  OWNER_PAIR_RETURN_TTL_MS,
  GUEST_RETURN_TTL_MS,
} from "../src/entry-path.js";
import type { EntryPath, ReturnStorage } from "../src/entry-path.js";

/** Enough of a location for the door check, plus the navigations it must refuse. */
interface FakeLocation {
  pathname: string;
  search: string;
  hash: string;
  assign: () => never;
  replace: () => never;
}

interface Entry {
  location: FakeLocation;
  history: { replaceState: (data: unknown, unused: string, url?: string) => void };
  calls: Array<{ data: unknown; unused: string; url?: string | undefined }>;
}

function fakeEntry(pathname: string, search = "", hash = ""): Entry {
  const calls: Array<{ data: unknown; unused: string; url?: string | undefined }> = [];
  const refuse = (name: string): never => {
    throw new Error(`location.${name}: the redirect must not navigate`);
  };
  return {
    location: {
      pathname,
      search,
      hash,
      assign: () => refuse("assign"),
      replace: () => refuse("replace"),
    },
    history: {
      replaceState(data: unknown, unused: string, url?: string): void {
        calls.push({ data, unused, url });
      },
    },
    calls,
  };
}

describe("classifyEntryPath", () => {
  const table: Array<[string, EntryPath]> = [
    ["/", "app"],
    ["/pair", "app"],
    ["/pair/", "app"],
    ["/pair//", "app"],
    ["/editor", "editor"],
    ["/editorial", "editor"],
    ["/editor/draft/7", "editor"],
    ["/g/7/0123456789abcdef", "guest"],
    ["/g", "unknown"],
    ["/sessions", "unknown"],
    ["/index.html", "unknown"],
    ["/pair/x", "unknown"],
    ["/does/not/exist", "unknown"],
  ];

  it.each(table)("classifies %s as %s", (pathname, expected) => {
    expect(classifyEntryPath(pathname)).toBe(expected);
  });
});

describe("homeHref", () => {
  it("is a bare / without a query or a hash", () => {
    expect(homeHref({ search: "", hash: "" })).toBe("/");
  });

  it("keeps the query and the fragment", () => {
    expect(homeHref({ search: "?tab=hosts", hash: "#CODE" })).toBe("/?tab=hosts#CODE");
  });
});

describe("redirectUnknownRoute", () => {
  it("sends an unknown path home with one replaceState and no navigation", () => {
    const entry = fakeEntry("/does/not/exist");
    expect(redirectUnknownRoute(entry.location, entry.history)).toBe(true);
    expect(entry.calls).toHaveLength(1);
    expect(entry.calls[0]?.data).toBeNull();
    expect(entry.calls[0]?.url).toBe("/");
    // The pathname is rewritten through the URL argument alone; the
    // navigation methods on the location were never touched.
    expect(entry.location.pathname).toBe("/does/not/exist");
  });

  it("preserves the query and the fragment", () => {
    const entry = fakeEntry("/sessions", "?tab=hosts", "#open");
    expect(redirectUnknownRoute(entry.location, entry.history)).toBe(true);
    expect(entry.calls).toHaveLength(1);
    expect(entry.calls[0]?.url).toBe("/?tab=hosts#open");
  });

  it("leaves the app's own paths untouched", () => {
    const known = ["/", "/pair", "/pair/", "/editor", "/editorial", "/g/7/0123456789abcdef"];
    for (const pathname of known) {
      const entry = fakeEntry(pathname);
      expect(redirectUnknownRoute(entry.location, entry.history), pathname).toBe(false);
      expect(entry.calls, pathname).toHaveLength(0);
    }
  });
});

describe("owner pair return", () => {
  const CODE = "7K3QH-M9P2X";
  const NOW = 1_700_000_000_000;

  /** Tab-only slot, in memory: sessionStorage is never touched here. */
  function fakeStore(): ReturnStorage {
    const data = new Map<string, string>();
    return {
      getItem: (key) => (data.has(key) ? (data.get(key) as string) : null),
      setItem: (key, value) => {
        data.set(key, value);
      },
      removeItem: (key) => {
        data.delete(key);
      },
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shares the sign-in trip lifetime with the guest return", () => {
    expect(OWNER_PAIR_RETURN_KEY).toBe("canopy.remote.ownerPairReturn");
    expect(OWNER_PAIR_RETURN_TTL_MS).toBe(GUEST_RETURN_TTL_MS);
  });

  it("round-trips the code, then reads as absent on the second resume", () => {
    const storage = fakeStore();
    rememberOwnerPairReturn(CODE, NOW, storage);
    expect(resumeOwnerPairReturn(NOW + 1000, storage)).toBe(CODE);
    expect(resumeOwnerPairReturn(NOW + 1000, storage)).toBeNull();
  });

  it("forgets the stored code on read (delete-on-use)", () => {
    const storage = fakeStore();
    rememberOwnerPairReturn(CODE, NOW, storage);
    expect(storage.getItem(OWNER_PAIR_RETURN_KEY)).not.toBeNull();
    resumeOwnerPairReturn(NOW + 1000, storage);
    expect(storage.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();
  });

  it("drops an expired code and forgets it", () => {
    const storage = fakeStore();
    rememberOwnerPairReturn(CODE, NOW, storage);
    expect(resumeOwnerPairReturn(NOW + OWNER_PAIR_RETURN_TTL_MS + 1, storage)).toBeNull();
    expect(storage.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();
  });

  it("drops a code stamped in the future", () => {
    const storage = fakeStore();
    rememberOwnerPairReturn(CODE, NOW, storage);
    expect(resumeOwnerPairReturn(NOW - 1, storage)).toBeNull();
    expect(storage.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();
  });

  it("stores nothing for a blank code", () => {
    const storage = fakeStore();
    rememberOwnerPairReturn("   ", NOW, storage);
    expect(storage.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();
    expect(resumeOwnerPairReturn(NOW + 1000, storage)).toBeNull();
  });

  it("reads malformed and blank entries as absent and drops them", () => {
    const malformed = fakeStore();
    malformed.setItem(OWNER_PAIR_RETURN_KEY, "not-json{{{");
    expect(resumeOwnerPairReturn(NOW, malformed)).toBeNull();
    expect(malformed.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();

    const blank = fakeStore();
    blank.setItem(OWNER_PAIR_RETURN_KEY, JSON.stringify({ code: "   ", at: NOW }));
    expect(resumeOwnerPairReturn(NOW + 1000, blank)).toBeNull();
    expect(blank.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();

    const wrongShape = fakeStore();
    wrongShape.setItem(OWNER_PAIR_RETURN_KEY, JSON.stringify({ path: "/pair", at: NOW }));
    expect(resumeOwnerPairReturn(NOW + 1000, wrongShape)).toBeNull();
    expect(wrongShape.getItem(OWNER_PAIR_RETURN_KEY)).toBeNull();
  });

  it("reads an absent entry as absent", () => {
    expect(resumeOwnerPairReturn(NOW, fakeStore())).toBeNull();
  });

  it("never puts the code in the URL", () => {
    const storage = fakeStore();
    const replaceState = vi.spyOn(globalThis.history, "replaceState");
    const hrefBefore = globalThis.location.href;
    try {
      rememberOwnerPairReturn(CODE, NOW, storage);
      expect(resumeOwnerPairReturn(NOW + 1000, storage)).toBe(CODE);
      for (const call of replaceState.mock.calls) {
        for (const arg of call) {
          expect(String(arg ?? "")).not.toContain(CODE);
        }
      }
      expect(globalThis.location.href).toBe(hrefBefore);
      expect(globalThis.location.href).not.toContain(CODE);
    } finally {
      replaceState.mockRestore();
    }
  });

  it("never puts the code in the cookies", () => {
    const storage = fakeStore();
    const cookiesBefore = document.cookie;
    rememberOwnerPairReturn(CODE, NOW, storage);
    expect(resumeOwnerPairReturn(NOW + 1000, storage)).toBe(CODE);
    expect(document.cookie).toBe(cookiesBefore);
    expect(document.cookie).not.toContain(CODE);
  });
});
