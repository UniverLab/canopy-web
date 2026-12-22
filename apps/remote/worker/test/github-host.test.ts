// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from "vitest";
import {
  __clearHostCache,
  checkAppToken,
  fetchUserStatus,
  UpstreamError,
  verifyHostStatus,
  verifyHostToken,
} from "../src/github.js";
import { fakeFetch } from "./fakes.js";

const ENV = {
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
};

const userRoute = { url: "api.github.com/user", status: 200, body: { id: 456, login: "host-user" } };
const appRouteFor = (id: number) => ({
  url: "applications/",
  status: 200,
  body: { user: { id, login: "host-user" } },
});

const throwingFetch = (async (): Promise<Response> => {
  throw new Error("network down");
}) as unknown as typeof fetch;

beforeEach(() => {
  __clearHostCache();
});

describe("verifyHostToken", () => {
  it("passes a token our app issued, with one extra app subrequest", async () => {
    const fake = fakeFetch([userRoute, appRouteFor(456)]);
    const user = await verifyHostToken("gho_valid", ENV, fake.fetchImpl);
    expect(user).toEqual({ id: 456, login: "host-user" });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toContain("api.github.com/user");
    expect(fake.calls[1]).toContain("applications/test-client-id/token");
    expect(JSON.parse(fake.bodies[1] as string)).toEqual({ access_token: "gho_valid" });
    expect(fake.missing).toEqual([]);
  });

  it("returns null on a 401 user lookup: GitHub rejected the token", async () => {
    const fake = fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);
    expect(await verifyHostToken("gho_bad", ENV, fake.fetchImpl)).toBeNull();
    expect(fake.missing).toEqual([]);
  });

  it("rejects a token issued to another app", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    expect(await verifyHostToken("gho_foreign", ENV, fake.fetchImpl)).toBeNull();
    expect(fake.missing).toEqual([]);
  });

  it("rejects an app check naming another user", async () => {
    const fake = fakeFetch([userRoute, appRouteFor(999)]);
    expect(await verifyHostToken("gho_valid", ENV, fake.fetchImpl)).toBeNull();
    expect(fake.missing).toEqual([]);
  });

  it("throws UpstreamError on a 403 user lookup", async () => {
    const fake = fakeFetch([{ url: "api.github.com/user", status: 403, body: { message: "Nope" } }]);
    await expect(verifyHostToken("gho_valid", ENV, fake.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    expect(fake.missing).toEqual([]);
  });

  it("throws UpstreamError on a 500 user lookup", async () => {
    const fake = fakeFetch([{ url: "api.github.com/user", status: 500, body: { message: "Down" } }]);
    await expect(verifyHostToken("gho_valid", ENV, fake.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    expect(fake.missing).toEqual([]);
  });

  it("throws UpstreamError when the user lookup throws", async () => {
    await expect(verifyHostToken("gho_valid", ENV, throwingFetch)).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });

  it("throws UpstreamError on an upstream app check", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 500, body: { message: "Down" } },
    ]);
    await expect(verifyHostToken("gho_valid", ENV, fake.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    expect(fake.missing).toEqual([]);
  });

  it("throws UpstreamError when the app check throws", async () => {
    const fake = fakeFetch([userRoute]);
    const fetchImpl = (async (input: URL | Request | string, init?: RequestInit): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("applications/")) {
        throw new Error("network down");
      }
      return fake.fetchImpl(input, init);
    }) as unknown as typeof fetch;
    await expect(verifyHostToken("gho_valid", ENV, fetchImpl)).rejects.toBeInstanceOf(UpstreamError);
  });

  it("reports a 401 lookup as bare unauth, not a throw: nobody is attested", async () => {
    const fake = fakeFetch([{ url: "api.github.com/user", status: 401, body: { message: "Bad" } }]);
    const status = await verifyHostStatus("gho_bad", ENV, fake.fetchImpl);
    expect(status).toEqual({ kind: "unauth" });
    expect(fake.missing).toEqual([]);
  });

  it("reports a foreign-app token as unauth carrying the attested user, not upstream", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    const status = await verifyHostStatus("gho_foreign", ENV, fake.fetchImpl);
    expect(status).toEqual({ kind: "unauth", user: { id: 456, login: "host-user" } });
    expect(fake.missing).toEqual([]);
  });

  it("reports a wrong-user app check as unauth carrying the attested user", async () => {
    const fake = fakeFetch([userRoute, appRouteFor(999)]);
    const status = await verifyHostStatus("gho_valid", ENV, fake.fetchImpl);
    expect(status).toEqual({ kind: "unauth", user: { id: 456, login: "host-user" } });
    expect(fake.missing).toEqual([]);
  });

  it("throws UpstreamError for an app-check 500", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 500, body: { message: "Down" } },
    ]);
    await expect(verifyHostStatus("gho_valid", ENV, fake.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    expect(fake.missing).toEqual([]);
  });

  it("caches a full pass and skips GitHub on the second call", async () => {
    const fake = fakeFetch([userRoute, appRouteFor(456)]);
    expect(await verifyHostToken("gho_valid", ENV, fake.fetchImpl)).toEqual({
      id: 456,
      login: "host-user",
    });
    expect(await verifyHostToken("gho_valid", ENV, fake.fetchImpl)).toEqual({
      id: 456,
      login: "host-user",
    });
    expect(fake.calls).toHaveLength(2);
    expect(fake.missing).toEqual([]);
  });

  it("never caches a rejection: a foreign-app unauth asks GitHub again", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    expect(await verifyHostStatus("gho_foreign", ENV, fake.fetchImpl)).toEqual({
      kind: "unauth",
      user: { id: 456, login: "host-user" },
    });
    expect(await verifyHostStatus("gho_foreign", ENV, fake.fetchImpl)).toEqual({
      kind: "unauth",
      user: { id: 456, login: "host-user" },
    });
    expect(fake.calls).toHaveLength(4);
    expect(fake.missing).toEqual([]);
  });
});

describe("fetchUserStatus", () => {
  it("reads a 200 naming a numeric id and a login as ok", async () => {
    const fake = fakeFetch([userRoute]);
    const status = await fetchUserStatus("gho_valid", fake.fetchImpl);
    expect(status).toEqual({ kind: "ok", user: { id: 456, login: "host-user" } });
  });

  it("reads a 401 as unauth", async () => {
    const fake = fakeFetch([{ url: "api.github.com/user", status: 401, body: {} }]);
    expect(await fetchUserStatus("gho_bad", fake.fetchImpl)).toEqual({ kind: "unauth" });
  });

  it.each([403, 422, 500])("throws UpstreamError on status %i", async (status) => {
    const fake = fakeFetch([{ url: "api.github.com/user", status, body: {} }]);
    await expect(fetchUserStatus("gho_valid", fake.fetchImpl)).rejects.toBeInstanceOf(UpstreamError);
  });

  it("throws UpstreamError when the lookup throws or reads badly", async () => {
    await expect(fetchUserStatus("gho_valid", throwingFetch)).rejects.toBeInstanceOf(UpstreamError);
    const malformed = fakeFetch([{ url: "api.github.com/user", status: 200, text: "not json" }]);
    await expect(fetchUserStatus("gho_valid", malformed.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    const nameless = fakeFetch([{ url: "api.github.com/user", status: 200, body: { id: 456 } }]);
    await expect(fetchUserStatus("gho_valid", nameless.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });
});

describe("checkAppToken", () => {
  it("passes a 200 naming the same user", async () => {
    const fake = fakeFetch([appRouteFor(456)]);
    expect(await checkAppToken("gho_valid", 456, ENV, fake.fetchImpl)).toBe("ok");
  });

  it("reads a 404 as unauth: the token is not this app's", async () => {
    const fake = fakeFetch([{ url: "applications/", status: 404, body: {} }]);
    expect(await checkAppToken("gho_foreign", 456, ENV, fake.fetchImpl)).toBe("unauth");
  });

  it("reads a 200 naming another user as unauth", async () => {
    const fake = fakeFetch([appRouteFor(999)]);
    expect(await checkAppToken("gho_valid", 456, ENV, fake.fetchImpl)).toBe("unauth");
  });

  it.each([403, 422, 500])("throws UpstreamError on status %i", async (status) => {
    const fake = fakeFetch([{ url: "applications/", status, body: {} }]);
    await expect(checkAppToken("gho_valid", 456, ENV, fake.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });

  it("throws UpstreamError without credentials, on a throw, or on a bad 200", async () => {
    const fake = fakeFetch([appRouteFor(456)]);
    await expect(checkAppToken("gho_valid", 456, {}, fake.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    await expect(checkAppToken("gho_valid", 456, ENV, throwingFetch)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    const malformed = fakeFetch([{ url: "applications/", status: 200, text: "not json" }]);
    await expect(
      checkAppToken("gho_valid", 456, ENV, malformed.fetchImpl),
    ).rejects.toBeInstanceOf(UpstreamError);
    const nameless = fakeFetch([{ url: "applications/", status: 200, body: { user: {} } }]);
    await expect(checkAppToken("gho_valid", 456, ENV, nameless.fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });
});
