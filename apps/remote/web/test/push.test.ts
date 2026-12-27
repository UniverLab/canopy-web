// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Shell } from "../src/app.js";
import { CatalogStore } from "../src/catalog.js";
import { PushController, clearAllPushSubscriptions, pushScope } from "../src/push.js";
import { SessionController } from "../src/session.js";
import { SessionStore } from "../src/sessions.js";
import { renderPushRow, wirePushRow } from "../src/push-view.js";
import { createFrameRouter } from "../src/router.js";

const TEST_KEY =
  "BGoXUi3xsUjsTytqLBDm4VoMS30LG5UXb62UwIk7fe-Rn7BKaP_Y1zuq8IRUT1ogSYxl638povo27DWGIq4BZwc";

interface StubSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
  unsubscribe: () => Promise<boolean>;
}

/** A service worker as the test sees it: its state and its own events. */
interface FakeWorker {
  state: string;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  become: (next: string) => void;
}

interface StubRegistration {
  scope: string;
  held: StubSubscription | null;
  active: FakeWorker | null;
  installing: FakeWorker | null;
  waiting: FakeWorker | null;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  pushManager: {
    getSubscription: () => Promise<StubSubscription | null>;
    subscribe: (options: unknown) => Promise<StubSubscription>;
  };
  unregister: () => Promise<boolean>;
}

interface StubWorker {
  worker: {
    register: (script: string, opts?: { scope?: string }) => Promise<StubRegistration>;
    getRegistration: (scope?: string) => Promise<StubRegistration | undefined>;
    getRegistrations: () => Promise<StubRegistration[]>;
  };
  regs: Map<string, StubRegistration>;
}

function makeSubscription(): StubSubscription {
  const endpoint = "https://push.example/endpoint";
  const keys = { p256dh: "cDI1Ng", auth: "YXV0aA" };
  return {
    endpoint,
    keys,
    toJSON: () => ({ endpoint, keys }),
    unsubscribe: vi.fn(async () => true),
  };
}

/** A worker in the given state whose state change can be driven by the test. */
function fakeWorker(state: string): FakeWorker {
  const listeners = new Set<() => void>();
  const worker: FakeWorker = {
    state,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
    become: (next) => {
      worker.state = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
  return worker;
}

function stubWorker(): StubWorker {
  const regs = new Map<string, StubRegistration>();
  const worker = {
    register: vi.fn(async (_script: string, opts?: { scope?: string }) => {
      const scope = opts?.scope ?? "/";
      let reg = regs.get(scope);
      if (!reg) {
        const sub = makeSubscription();
        const full: StubRegistration = {
          scope,
          held: null,
          active: fakeWorker("activated"),
          installing: null,
          waiting: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          pushManager: {
            getSubscription: vi.fn(async () => full.held),
            subscribe: vi.fn(async () => {
              full.held = sub;
              return sub;
            }),
          },
          unregister: vi.fn(async () => {
            regs.delete(scope);
            return true;
          }),
        };
        reg = full;
        regs.set(scope, reg);
      }
      return reg;
    }),
    getRegistration: vi.fn(async (scope?: string) => regs.get(scope ?? "")),
    getRegistrations: vi.fn(async () => [...regs.values()]),
  };
  Object.defineProperty(globalThis.navigator, "serviceWorker", {
    value: worker,
    configurable: true,
  });
  return { worker, regs };
}

function stubNotification(permission: NotificationPermission, answer: NotificationPermission) {
  vi.stubGlobal("Notification", {
    permission,
    requestPermission: vi.fn(async () => answer),
  });
}

function makeController(sent: string[], changes: string[]) {
  const ctrl = new PushController({
    send: (data: string) => {
      sent.push(data);
      return true;
    },
    onChange: () => {
      changes.push("change");
    },
  });
  ctrl.handleHello(["push"], true);
  return ctrl;
}

/** Answer one full turnOn: key request, then subscribe, both through the host. */
async function turnOnThrough(ctrl: PushController, sent: string[], id: string): Promise<void> {
  const done = ctrl.turnOn(id);
  await vi.waitFor(() => {
    expect(ofType(sent, "push_key")).toHaveLength(ofType(sent, "push_subscribe").length + 1);
  });
  const keys = ofType(sent, "push_key");
  const keyReq = keys[keys.length - 1]?.req as string;
  expect(ctrl.handleKey({ req: keyReq, key: TEST_KEY })).toBe(true);
  await vi.waitFor(() => {
    expect(ofType(sent, "push_subscribe")).toHaveLength(ofType(sent, "push_key").length);
  });
  const subs = ofType(sent, "push_subscribe");
  const subReq = subs[subs.length - 1]?.req as string;
  expect(ctrl.handleOk(subReq)).toBe(true);
  await done;
}

const framesOf = (sent: string[]) => sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
const ofType = (sent: string[], t: string) => framesOf(sent).filter((frame) => frame.t === t);

let current: StubWorker | null = null;

beforeEach(() => {
  vi.stubGlobal("PushManager", class {});
  stubNotification("granted", "granted");
  current = stubWorker();
});

afterEach(() => {
  current = null;
  vi.unstubAllGlobals();
  Reflect.deleteProperty(
    globalThis.navigator as unknown as Record<string, unknown>,
    "serviceWorker",
  );
});

describe("pushScope", () => {
  it("scopes one registration per host, with the id percent-encoded", () => {
    expect(pushScope("h1")).toBe("/push/h1/");
    expect(pushScope("a/b?c")).toBe("/push/a%2Fb%3Fc/");
    // An id that tried to break out still lands under one /push/ scope.
    expect(pushScope("../x")).toBe("/push/..%2Fx/");
  });
});

describe("PushController hello gating", () => {
  it("shows the row only for an owner whose hello carries push", () => {
    const sent: string[] = [];
    const ctrl = new PushController({
      send: (data: string) => {
        sent.push(data);
        return true;
      },
      onChange: () => {},
    });
    ctrl.handleHello([], true);
    expect(ctrl.supports("h1")).toBe(false);
    ctrl.handleHello(["push"], false);
    expect(ctrl.supports("h1")).toBe(false);
    ctrl.handleHello(["push"], true);
    expect(ctrl.supports("h1")).toBe(true);
  });

  it("ignores toggles while hidden", async () => {
    const sent: string[] = [];
    const ctrl = new PushController({
      send: (data: string) => {
        sent.push(data);
        return true;
      },
      onChange: () => {},
    });
    ctrl.handleHello([], true);
    await ctrl.turnOn("h1");
    await ctrl.turnOff("h1");
    expect(sent).toEqual([]);
  });
});

describe("PushController turnOn", () => {
  it("asks the key, subscribes and sends the subscription, then shows on", async () => {
    const sent: string[] = [];
    const changes: string[] = [];
    const ctrl = makeController(sent, changes);
    await turnOnThrough(ctrl, sent, "h1");
    const sub = ofType(sent, "push_subscribe")[0];
    expect(sub).toMatchObject({
      req: expect.any(String),
      endpoint: "https://push.example/endpoint",
      p256dh: "cDI1Ng",
      auth: "YXV0aA",
    });
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
    expect(changes.length).toBeGreaterThan(0);
  });

  it("reports a refused permission as blocked text and sends nothing", async () => {
    stubNotification("denied", "denied");
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await ctrl.turnOn("h1");
    expect(sent).toEqual([]);
    expect(ctrl.state("h1").status).toBe("blocked");
    expect(ctrl.state("h1").note).toContain("site settings");
  });

  it("reads a dismissed prompt as off with a note, not a silent nothing", async () => {
    stubNotification("default", "default");
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await ctrl.turnOn("h1");
    expect(sent).toEqual([]);
    expect(ctrl.state("h1")).toMatchObject({ status: "off" });
    expect(ctrl.state("h1").note).toContain("dismissed");
  });

  it("keeps a mismatched req pending and fails the host's error", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_key")).toHaveLength(1);
    });
    const keyReq = ofType(sent, "push_key")[0]?.req as string;
    // An ok never settles a key request; an unknown key settles nothing.
    expect(ctrl.handleOk(keyReq)).toBe(false);
    expect(ctrl.handleKey({ req: "r-nope", key: TEST_KEY })).toBe(false);
    expect(ctrl.handleError("r-nope", "gone")).toBe(false);
    expect(ctrl.state("h1").status).toBe("busy");
    // The host's refusal lands on the row: off with the host's message.
    expect(ctrl.handleError(keyReq, "unsupported")).toBe(true);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: "unsupported" });
  });

  it("stays off when nothing goes out", async () => {
    const ctrl = new PushController({ send: () => false, onChange: () => {} });
    ctrl.handleHello(["push"], true);
    await ctrl.turnOn("h1");
    expect(ctrl.state("h1").status).toBe("off");
    expect(ctrl.state("h1").note).toContain("Could not reach the host");
  });
});

/** A registration whose workers the test places; updatefound is driven by fireUpdatefound. */
interface ScriptedRegistration extends StubRegistration {
  fireUpdatefound: () => void;
}

function scriptedRegistration(workers: {
  active?: FakeWorker;
  installing?: FakeWorker;
  waiting?: FakeWorker;
}): ScriptedRegistration {
  const updates = new Set<() => void>();
  const sub = makeSubscription();
  const reg: ScriptedRegistration = {
    scope: pushScope("h1"),
    held: null,
    active: workers.active ?? null,
    installing: workers.installing ?? null,
    waiting: workers.waiting ?? null,
    addEventListener: (_type, listener) => {
      updates.add(listener);
    },
    removeEventListener: (_type, listener) => {
      updates.delete(listener);
    },
    pushManager: {
      getSubscription: vi.fn(async () => reg.held),
      subscribe: vi.fn(async () => {
        reg.held = sub;
        return sub;
      }),
    },
    unregister: vi.fn(async () => true),
    fireUpdatefound: () => {
      for (const listener of [...updates]) {
        listener();
      }
    },
  };
  return reg;
}

/** Makes the next register call return this registration. */
function registerReturns(reg: StubRegistration): void {
  if (!current) {
    throw new Error("no stub worker");
  }
  current.worker.register = vi.fn(async () => reg);
}

/** Lets pending timers and microtasks run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** The key reply of the newest key request, then a flush: the register runs next. */
async function answerKey(ctrl: PushController, sent: string[]): Promise<void> {
  await flush();
  const keys = ofType(sent, "push_key");
  ctrl.handleKey({ req: keys[keys.length - 1]?.req as string, key: TEST_KEY });
  await flush();
}

/** The newest subscribe frame's req, answered as ok. */
function answerSubscribe(ctrl: PushController, sent: string[]): void {
  const subs = ofType(sent, "push_subscribe");
  ctrl.handleOk(subs[subs.length - 1]?.req as string);
}

describe("PushController first-tap activation and reply limits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("subscribes at once when the new registration has an active worker", async () => {
    const reg = scriptedRegistration({ active: fakeWorker("activated") });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    expect(reg.pushManager.subscribe).toHaveBeenCalledTimes(1);
    answerSubscribe(ctrl, sent);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
  });

  it("waits for an installing worker and subscribes only once it activates", async () => {
    const worker = fakeWorker("installing");
    const reg = scriptedRegistration({ installing: worker });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
    worker.become("activated");
    await flush();
    expect(reg.pushManager.subscribe).toHaveBeenCalledTimes(1);
    answerSubscribe(ctrl, sent);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on" });
  });

  it("waits for a waiting worker that activates later", async () => {
    const worker = fakeWorker("installed");
    const reg = scriptedRegistration({ waiting: worker });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
    worker.become("activated");
    await flush();
    expect(reg.pushManager.subscribe).toHaveBeenCalledTimes(1);
    answerSubscribe(ctrl, sent);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on" });
  });

  it("fails at once when the worker is already redundant", async () => {
    const reg = scriptedRegistration({ installing: fakeWorker("redundant") });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    await done;
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
    expect(ctrl.state("h1")).toMatchObject({
      status: "off",
      note: "Notifications could not start in this browser. Try again.",
    });
  });

  it("waits for updatefound when the registration has no worker, then for activation", async () => {
    const reg = scriptedRegistration({});
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
    const worker = fakeWorker("installing");
    reg.installing = worker;
    reg.fireUpdatefound();
    worker.become("activated");
    await flush();
    expect(reg.pushManager.subscribe).toHaveBeenCalledTimes(1);
    answerSubscribe(ctrl, sent);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on" });
  });

  it("fails after 10 seconds when no worker activates, and sends no subscription", async () => {
    const reg = scriptedRegistration({ installing: fakeWorker("installing") });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
    expect(ofType(sent, "push_subscribe")).toEqual([]);
    expect(ctrl.state("h1")).toMatchObject({
      status: "off",
      note: "Notifications could not start in this browser. Try again.",
    });
  });

  it("fails an installing worker that activates only after 11 seconds", async () => {
    const worker = fakeWorker("installing");
    const reg = scriptedRegistration({ installing: worker });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    await vi.advanceTimersByTimeAsync(1_000);
    worker.become("activated");
    await flush();
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
    expect(ctrl.state("h1")).toMatchObject({ status: "off" });
  });

  it("retries after an activation failure and succeeds once a worker is active", async () => {
    const reg = scriptedRegistration({ installing: fakeWorker("installing") });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const first = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    await vi.advanceTimersByTimeAsync(10_000);
    await first;
    expect(ctrl.state("h1").status).toBe("off");
    reg.active = fakeWorker("activated");
    reg.installing = null;
    const second = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    expect(reg.pushManager.subscribe).toHaveBeenCalledTimes(1);
    answerSubscribe(ctrl, sent);
    await second;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
  });

  it("fails a host reply that comes after 15 seconds, drops it, and the next attempt works", async () => {
    const reg = scriptedRegistration({ active: fakeWorker("activated") });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const first = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    const lateReq = ofType(sent, "push_subscribe")[0]?.req as string;
    await vi.advanceTimersByTimeAsync(15_000);
    await first;
    expect(ctrl.state("h1")).toMatchObject({
      status: "off",
      note: "The host did not answer. Try again.",
    });
    expect(ctrl.handleOk(lateReq)).toBe(false);
    expect(ctrl.state("h1").status).toBe("off");
    const second = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    const subs = ofType(sent, "push_subscribe");
    expect(subs[subs.length - 1]?.req).not.toBe(lateReq);
    answerSubscribe(ctrl, sent);
    await second;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
  });

  it("fails every pending request when the channel closes, and a retry succeeds", async () => {
    const reg = scriptedRegistration({ active: fakeWorker("activated") });
    registerReturns(reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const first = ctrl.turnOn("h1");
    await flush();
    const oldKey = ofType(sent, "push_key")[0]?.req as string;
    ctrl.handleClosed();
    await first;
    expect(ctrl.state("h1")).toMatchObject({
      status: "off",
      note: "The connection closed. Try again.",
    });
    expect(ctrl.handleKey({ req: oldKey, key: TEST_KEY })).toBe(false);
    const second = ctrl.turnOn("h1");
    await answerKey(ctrl, sent);
    answerSubscribe(ctrl, sent);
    await second;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
  });
});

describe("PushController turnOff", () => {
  it("unsubscribes, tells the host and drops only its own scope", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await turnOnThrough(ctrl, sent, "h1");
    expect(ctrl.state("h1").status).toBe("on");
    sent.length = 0;
    const done = ctrl.turnOff("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_unsubscribe")).toHaveLength(1);
    });
    expect(ctrl.handleOk(ofType(sent, "push_unsubscribe")[0]?.req as string)).toBe(true);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
    expect(current?.worker.getRegistration).toHaveBeenCalledWith("/push/h1/");
    expect([...(current?.regs.keys() ?? [])]).toEqual([]);
  });

  it("stays on with the host's message when the goodbye fails", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await turnOnThrough(ctrl, sent, "h1");
    sent.length = 0;
    const done = ctrl.turnOff("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_unsubscribe")).toHaveLength(1);
    });
    expect(ctrl.handleError(ofType(sent, "push_unsubscribe")[0]?.req as string, "busy")).toBe(true);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: "busy" });
  });

  it("never silences another host", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await turnOnThrough(ctrl, sent, "h1");
    await turnOnThrough(ctrl, sent, "h2");
    expect(ctrl.state("h1").status).toBe("on");
    expect(ctrl.state("h2").status).toBe("on");
    expect([...(current?.regs.keys() ?? [])].sort()).toEqual(["/push/h1/", "/push/h2/"]);
    sent.length = 0;
    const done = ctrl.turnOff("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_unsubscribe")).toHaveLength(1);
    });
    ctrl.handleOk(ofType(sent, "push_unsubscribe")[0]?.req as string);
    await done;
    expect(ctrl.state("h1").status).toBe("off");
    expect(ctrl.state("h2").status).toBe("on");
    expect([...(current?.regs.keys() ?? [])]).toEqual(["/push/h2/"]);
  });
});

/** A registration of this host that already holds a subscription. */
function seedSubscription(): ScriptedRegistration {
  const reg = scriptedRegistration({ active: fakeWorker("activated") });
  reg.held = makeSubscription();
  current?.regs.set(pushScope("h1"), reg);
  return reg;
}

describe("PushController restore", () => {
  it("sends the held subscription again: busy, then on, one push_subscribe with its endpoint", async () => {
    seedSubscription();
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    expect(ctrl.state("h1").status).toBe("busy");
    answerSubscribe(ctrl, sent);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
    const subs = ofType(sent, "push_subscribe");
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      endpoint: "https://push.example/endpoint",
      p256dh: "cDI1Ng",
      auth: "YXV0aA",
    });
  });

  it("never asks for permission, registers a worker or subscribes", async () => {
    const reg = seedSubscription();
    const ask = vi.mocked(Notification.requestPermission);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    answerSubscribe(ctrl, sent);
    await done;
    expect(ask).not.toHaveBeenCalled();
    expect(current?.worker.register).not.toHaveBeenCalled();
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("leaves the row untouched with no frame when the permission is default or denied", async () => {
    for (const permission of ["default", "denied"] as const) {
      seedSubscription();
      stubNotification(permission, permission);
      const sent: string[] = [];
      const ctrl = makeController(sent, []);
      await ctrl.restore("h1");
      expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
      expect(ofType(sent, "push_subscribe")).toHaveLength(0);
    }
  });

  it("leaves the row untouched with no frame when there is no registration", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await ctrl.restore("h1");
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
    expect(sent).toHaveLength(0);
  });

  it("leaves the row untouched with no frame when the registration holds no subscription", async () => {
    const reg = scriptedRegistration({ active: fakeWorker("activated") });
    current?.regs.set(pushScope("h1"), reg);
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await ctrl.restore("h1");
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
    expect(sent).toHaveLength(0);
  });

  it("leaves a busy row untouched and sends no second frame", async () => {
    seedSubscription();
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    await ctrl.restore("h1");
    expect(ctrl.state("h1").status).toBe("busy");
    expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    answerSubscribe(ctrl, sent);
    await done;
    expect(ctrl.state("h1").status).toBe("on");
  });

  it("sends an on row's subscription again: busy, then on", async () => {
    seedSubscription();
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const first = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    answerSubscribe(ctrl, sent);
    await first;
    expect(ctrl.state("h1").status).toBe("on");
    sent.length = 0;
    const again = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    expect(ctrl.state("h1").status).toBe("busy");
    answerSubscribe(ctrl, sent);
    await again;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: null });
  });

  it("returns an off row to off with no note when the host answers with an error", async () => {
    seedSubscription();
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    const req = ofType(sent, "push_subscribe")[0]?.req as string;
    expect(ctrl.handleError(req, "busy")).toBe(true);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
  });

  it("returns an on row to its previous note when the host answers with an error", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    await turnOnThrough(ctrl, sent, "h1");
    sent.length = 0;
    const off = ctrl.turnOff("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_unsubscribe")).toHaveLength(1);
    });
    ctrl.handleError(ofType(sent, "push_unsubscribe")[0]?.req as string, "busy");
    await off;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: "busy" });
    sent.length = 0;
    const done = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    ctrl.handleError(ofType(sent, "push_subscribe")[0]?.req as string, "gone");
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "on", note: "busy" });
  });

  it("returns the row when the channel closes during the restore", async () => {
    seedSubscription();
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.restore("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    ctrl.handleClosed();
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
  });
});

describe("PushController restore reply limit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the row to off with no note after 15 seconds, and drops a late reply", async () => {
    seedSubscription();
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const done = ctrl.restore("h1");
    await flush();
    const req = ofType(sent, "push_subscribe")[0]?.req as string;
    await vi.advanceTimersByTimeAsync(15_000);
    await done;
    expect(ctrl.state("h1")).toMatchObject({ status: "off", note: null });
    expect(ctrl.handleOk(req)).toBe(false);
    expect(ctrl.state("h1").status).toBe("off");
  });
});

describe("push routing", () => {
  it("settles a subscribe through the real router without touching a sheet", async () => {
    const sent: string[] = [];
    const ctrl = makeController(sent, []);
    const sheetErrors: string[] = [];
    const sheetOks: string[] = [];
    const shell = {
      ensureTerminal: () => {},
      sheetSpawned: () => {},
      sheetComposed: () => {},
      sheetScheduled: () => {},
      sheetScheduledList: () => {},
      sheetOk: (req: string) => {
        sheetOks.push(req);
      },
      sheetError: (message: string) => {
        sheetErrors.push(message);
      },
    } as unknown as Shell;
    const controller = new SessionController({
      send: () => true,
      terminal: () => ({
        write: () => {},
        clear: () => {},
      }),
      onExited: () => {},
    });
    const router = createFrameRouter({
      store: new SessionStore(),
      controller,
      shell,
      catalog: new CatalogStore(),
      push: ctrl,
    });
    const done = ctrl.turnOn("h1");
    await vi.waitFor(() => {
      expect(ofType(sent, "push_key")).toHaveLength(1);
    });
    const keyReq = ofType(sent, "push_key")[0]?.req as string;
    router.handleFrame({ t: "push_key", req: keyReq, key: TEST_KEY });
    await vi.waitFor(() => {
      expect(ofType(sent, "push_subscribe")).toHaveLength(1);
    });
    const subReq = ofType(sent, "push_subscribe")[0]?.req as string;
    router.handleFrame({ t: "ok", req: subReq });
    await done;
    expect(ctrl.state("h1").status).toBe("on");
    expect(sheetOks).toEqual([]);
    // A foreign push_key never surfaces as a dialog error.
    router.handleFrame({ t: "push_key", req: "r-foreign", key: TEST_KEY });
    expect(sheetErrors).toEqual([]);
  });
});

describe("clearAllPushSubscriptions", () => {
  it("removes every push subscription and registration, keeping the rest", async () => {
    if (!current) {
      throw new Error("no stub worker");
    }
    for (const scope of ["/push/h1/", "/push/h2/"]) {
      const reg = await current.worker.register("/push-sw.js", { scope });
      await reg.pushManager.subscribe({ userVisibleOnly: true });
    }
    const other = await current.worker.register("/app.js", { scope: "/app/" });
    await clearAllPushSubscriptions();
    expect([...current.regs.keys()]).toEqual(["/app/"]);
    expect(other.unregister).not.toHaveBeenCalled();
  });
});

describe("renderPushRow", () => {
  const model = {
    supported: true,
    status: "off" as const,
    note: null as string | null,
    iosNeedsInstall: false,
    hostLabel: "demo host",
  };

  it("hides the row without the feature", () => {
    expect(renderPushRow({ ...model, supported: false })).toBe("");
  });

  it("paints the toggle with the real state and escapes its text", () => {
    const off = renderPushRow(model);
    expect(off).toContain('aria-checked="false"');
    expect(off).toContain("Off for this host");
    expect(off).toContain("demo host");
    const on = renderPushRow({ ...model, status: "on" });
    expect(on).toContain('aria-checked="true"');
    expect(on).toContain("On for this host");
    const busy = renderPushRow({ ...model, status: "busy" });
    expect(busy).toContain("disabled");
    const noted = renderPushRow({ ...model, note: "<img src=x>" });
    expect(noted).toContain("&lt;img src=x&gt;");
    expect(noted).not.toContain("<img");
    const named = renderPushRow({ ...model, hostLabel: "<b>evil</b>" });
    expect(named).toContain("&lt;b&gt;evil&lt;/b&gt;");
  });

  it("explains the home-screen steps on an iPhone outside the app", () => {
    const ios = renderPushRow({ ...model, iosNeedsInstall: true });
    expect(ios).toContain("Add to Home Screen");
    expect(ios).not.toContain('id="push-toggle"');
  });

  it("never offers installation: the install banner owns the install row", () => {
    expect(renderPushRow(model)).not.toContain('id="push-install"');
    expect(renderPushRow(model)).not.toContain("Install app");
  });

  it("wires the toggle button", () => {
    const root = document.createElement("div");
    root.innerHTML = renderPushRow(model);
    let toggled = 0;
    wirePushRow(root, {
      onToggle: () => {
        toggled += 1;
      },
    });
    root.querySelector<HTMLButtonElement>("#push-toggle")?.click();
    expect(toggled).toBe(1);
  });
});
