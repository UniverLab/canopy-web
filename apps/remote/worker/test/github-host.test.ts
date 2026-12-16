// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from "vitest";
import { __clearHostCache, verifyHostStatus, verifyHostToken } from "../src/github.js";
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

  it("returns null on an upstream app check", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 500, body: { message: "Down" } },
    ]);
    expect(await verifyHostToken("gho_valid", ENV, fake.fetchImpl)).toBeNull();
    expect(fake.missing).toEqual([]);
  });

  it("reports a foreign-app token as unauth, not upstream", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 404, body: { message: "Not Found" } },
    ]);
    const status = await verifyHostStatus("gho_foreign", ENV, fake.fetchImpl);
    expect(status.kind).toBe("unauth");
    expect(fake.missing).toEqual([]);
  });

  it("reports an app-check 500 as upstream", async () => {
    const fake = fakeFetch([
      userRoute,
      { url: "applications/", status: 500, body: { message: "Down" } },
    ]);
    const status = await verifyHostStatus("gho_valid", ENV, fake.fetchImpl);
    expect(status.kind).toBe("upstream");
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
});
