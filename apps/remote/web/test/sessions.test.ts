// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSessions, SessionStore } from "../src/sessions.js";
import type { SessionNotify } from "../src/sessions.js";
import type { SessionItem } from "../src/protocol.js";

const NOW = 1793100000_000;

function item(overrides: Partial<SessionItem> = {}): SessionItem {
  return {
    id: "s1",
    name: "build",
    cli: "muse",
    model: "spark",
    workdir: "/home/u/proj",
    status: "running",
    kind: "agent",
    lastOutputAt: NOW - 12_000,
    ...overrides,
  };
}

describe("SessionStore", () => {
  it("replaces, adds, removes and marks exited with notifications", () => {
    const store = new SessionStore();
    const seen: number[] = [];
    const stop = store.subscribe(() => seen.push(store.size));
    store.replace([item(), item({ id: "s2", name: "docs" })]);
    expect(store.list().map((row) => row.id)).toEqual(["s1", "s2"]);
    store.add(item({ id: "s3", name: "aaa" }));
    expect(store.list().map((row) => row.id)).toEqual(["s3", "s1", "s2"]);
    store.markExited("s1");
    expect(store.get("s1")?.status).toBe("exited");
    store.remove("s2");
    expect(store.get("s2")).toBeNull();
    expect(seen).toEqual([2, 3, 3, 2]);
    stop();
    store.remove("s1");
    expect(seen).toEqual([2, 3, 3, 2]);
  });

  it("ignores removals and exits of unknown sessions", () => {
    const store = new SessionStore();
    const notify = vi.fn();
    store.subscribe(notify);
    store.remove("ghost");
    store.markExited("ghost");
    expect(notify).not.toHaveBeenCalled();
  });

  it("sets, reads and clears one notification per session", () => {
    const store = new SessionStore();
    const seen: number[] = [];
    store.subscribe(() => seen.push(store.notifies.size));
    expect(store.getNotify("s1")).toBeNull();
    store.setNotify("s1", {
      title: "Needs your approval",
      body: "Board ready",
      kind: "approval_needed",
      at: NOW,
    });
    expect(store.getNotify("s1")).toEqual({
      title: "Needs your approval",
      body: "Board ready",
      kind: "approval_needed",
      at: NOW,
    });
    // The latest notification wins, like the latest frame.
    store.setNotify("s1", { title: "Render finished", body: "done", kind: "finished", at: NOW });
    expect(store.getNotify("s1")?.kind).toBe("finished");
    expect(store.notifies.size).toBe(1);
    store.clearNotify("s1");
    expect(store.getNotify("s1")).toBeNull();
    // Clearing what is not there notifies nobody.
    store.clearNotify("ghost");
    expect(seen).toEqual([1, 1, 0]);
  });

  it("drops the notification when its session is removed", () => {
    const store = new SessionStore();
    const seen: number[] = [];
    store.subscribe(() => seen.push(store.notifies.size));
    store.replace([item(), item({ id: "s2", name: "plain" })]);
    store.setNotify("s2", { title: "Render finished", body: "done", kind: "finished", at: NOW });
    store.remove("s2");
    expect(store.getNotify("s2")).toBeNull();
    expect(store.getNotify("s1")).toBeNull();
    expect(seen).toEqual([0, 1, 0]);
  });
});

describe("renderSessions", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function render(items: SessionItem[], notify?: ReadonlyMap<string, SessionNotify>) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const opened: string[] = [];
    let news = 0;
    renderSessions(
      root,
      items,
      NOW,
      {
        onOpen: (id) => opened.push(id),
        onNew: () => {
          news += 1;
        },
      },
      undefined,
      true,
      false,
      notify,
    );
    return { root, opened, news: () => news };
  }

  it("shows name, cli and model, workdir basename, dot and age", () => {
    const { root, opened } = render([item()]);
    const row = root.querySelector<HTMLButtonElement>('[data-session="s1"]');
    expect(row?.querySelector(".session-name")?.textContent).toBe("build");
    expect(row?.querySelector(".session-sub")?.textContent).toBe("muse · spark · proj");
    expect(row?.querySelector(".session-age")?.textContent).toBe("last output 12s ago");
    expect(row?.querySelector(".dot-run")).not.toBeNull();
    row?.click();
    expect(opened).toEqual(["s1"]);
  });

  it("marks what each row is: bot, shell or the square of a dead one", () => {
    const { root } = render([
      item({ id: "agent", cli: "muse", kind: "agent" }),
      item({ id: "shell", cli: "", kind: "terminal" }),
      item({ id: "dead", cli: "muse", status: "exited", kind: "agent" }),
    ]);
    const kind = (id: string) =>
      root.querySelector(`[data-session="${id}"] .session-kind`)?.getAttribute("data-kind");
    expect(kind("agent")).toBe("bot");
    expect(kind("shell")).toBe("squareTerminal");
    expect(kind("dead")).toBe("square");
    for (const id of ["agent", "shell", "dead"]) {
      expect(root.querySelector(`[data-session="${id}"] .session-kind svg`), id).not.toBeNull();
    }
  });

  it("renders the dead dot for exited sessions", () => {
    const { root } = render([item({ status: "exited" })]);
    expect(root.querySelector(".dot-dead")).not.toBeNull();
  });

  it("shows the New button and the empty state", () => {
    const empty = render([]);
    expect(empty.root.querySelector(".empty")?.textContent).toContain("No sessions");
    empty.root.querySelector<HTMLButtonElement>("#session-new")?.click();
    expect(empty.news()).toBe(1);
  });

  it("heads the owner list with no Sessions title, the guest list with Shared sessions", () => {
    const { root } = render([item()]);
    // The tab above already says Sessions: the head holds only the button.
    expect(root.querySelector(".sessions-head h2")).toBeNull();
    expect(root.querySelector(".sessions-head #session-new")).not.toBeNull();
    const guest = document.createElement("div");
    document.body.appendChild(guest);
    renderSessions(
      guest,
      [item()],
      NOW,
      { onOpen: () => {}, onNew: () => {} },
      undefined,
      true,
      true,
    );
    expect(guest.querySelector(".sessions-head h2")?.textContent).toBe("Shared sessions");
  });

  it("escapes session names", () => {
    const { root } = render([item({ name: "<img src=x>" })]);
    expect(root.querySelector(".session-name")?.innerHTML).toBe("&lt;img src=x&gt;");
  });

  it("renders the guest list with no New button", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const opened: string[] = [];
    renderSessions(
      root,
      [item()],
      NOW,
      {
        onOpen: (id) => opened.push(id),
        onNew: () => {},
      },
      undefined,
      true,
      true,
    );
    expect(root.querySelector(".sessions-head h2")?.textContent).toBe("Shared sessions");
    expect(root.querySelector("#session-new")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-session="s1"]')?.click();
    expect(opened).toEqual(["s1"]);
  });

  it("sessions-groups-ordering: agents above terminals whatever the names", () => {
    const { root } = render([
      item({ id: "t1", name: "aaa-shell", kind: "terminal", cli: "" }),
      item({ id: "a1", name: "zzz-agent", kind: "agent" }),
      item({ id: "a2", name: "mmm-agent", kind: "agent" }),
      item({ id: "t2", name: "zzz-shell", kind: "terminal", cli: "" }),
    ]);
    const order = [...root.querySelectorAll("[data-session]")].map((row) =>
      row.getAttribute("data-session"),
    );
    expect(order).toEqual(["a2", "a1", "t1", "t2"]);
    const headings = [...root.querySelectorAll(".session-group")].map((h) => h.textContent);
    expect(headings).toEqual(["Agents", "Terminals"]);
    expect(root.querySelectorAll("ul.session-list")).toHaveLength(2);
  });

  it("sessions-groups-icon-per-kind: the host kind picks the mark, not the cli", () => {
    const { root } = render([
      item({ id: "bare-agent", cli: "", kind: "agent" }),
      item({ id: "cli-shell", cli: "muse", kind: "terminal" }),
    ]);
    const mark = (id: string) =>
      root.querySelector(`[data-session="${id}"] .session-kind`)?.getAttribute("data-kind");
    expect(mark("bare-agent")).toBe("bot");
    expect(mark("cli-shell")).toBe("squareTerminal");
  });

  it("sessions-groups-headings-only-for-non-empty: one group hides the other", () => {
    const agents = render([item({ id: "a1", kind: "agent" })]);
    expect([...agents.root.querySelectorAll(".session-group")].map((h) => h.textContent)).toEqual([
      "Agents",
    ]);
    expect(agents.root.querySelectorAll("ul.session-list")).toHaveLength(1);
    const terminals = render([item({ id: "t1", kind: "terminal", cli: "" })]);
    expect(
      [...terminals.root.querySelectorAll(".session-group")].map((h) => h.textContent),
    ).toEqual(["Terminals"]);
    expect(terminals.root.querySelectorAll("ul.session-list")).toHaveLength(1);
    const empty = render([]);
    expect(empty.root.querySelector(".session-group")).toBeNull();
    expect(empty.root.querySelector("p.empty")?.textContent).toBe("No sessions on this host.");
  });

  it("sessions-groups-unknown-kind: anything but terminal reads as an agent", () => {
    const { root } = render([
      item({ id: "odd", name: "odd", kind: "sidecar" }),
      item({ id: "blank", name: "blank", kind: "" }),
      item({ id: "shell", name: "shell", kind: "terminal", cli: "" }),
    ]);
    const lists = root.querySelectorAll("ul.session-list");
    expect(lists).toHaveLength(2);
    const inList = (list: number) =>
      [...(lists[list]?.querySelectorAll("[data-session]") ?? [])].map((row) =>
        row.getAttribute("data-session"),
      );
    expect(inList(0)).toEqual(["blank", "odd"]);
    expect(inList(1)).toEqual(["shell"]);
    const mark = (id: string) =>
      root.querySelector(`[data-session="${id}"] .session-kind`)?.getAttribute("data-kind");
    expect(mark("odd")).toBe("bot");
    expect(mark("blank")).toBe("bot");
  });

  it("sessions-groups-guest: the shared list groups identically", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(
      root,
      [
        item({ id: "t1", name: "aaa-shell", kind: "terminal", cli: "" }),
        item({ id: "a1", name: "zzz-agent", kind: "agent" }),
      ],
      NOW,
      { onOpen: () => {}, onNew: () => {} },
      undefined,
      true,
      true,
    );
    expect(root.querySelector(".sessions-head h2")?.textContent).toBe("Shared sessions");
    expect(root.querySelector("#session-new")).toBeNull();
    expect([...root.querySelectorAll(".session-group")].map((h) => h.textContent)).toEqual([
      "Agents",
      "Terminals",
    ]);
    const order = [...root.querySelectorAll("[data-session]")].map((row) =>
      row.getAttribute("data-session"),
    );
    expect(order).toEqual(["a1", "t1"]);
  });

  it("sessions-groups-shelf-above: the host shelf row stays above the first group", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(
      root,
      [
        item({ id: "t1", name: "aaa-shell", kind: "terminal", cli: "" }),
        item({ id: "a1", name: "zzz-agent", kind: "agent" }),
      ],
      NOW,
      { onOpen: () => {}, onNew: () => {} },
      { enabled: true, unseen: 2, onOpenShelf: () => {} },
    );
    const order = [...root.querySelectorAll("#host-shelf-row, .session-group")].map((el) =>
      el.id === "host-shelf-row" ? "shelf" : el.textContent,
    );
    expect(order).toEqual(["shelf", "Agents", "Terminals"]);
  });

  it("sessions-union-row: one Shelf row at zero files, no per-row counts", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    let opened = 0;
    renderSessions(root, [item()], NOW, { onOpen: () => {}, onNew: () => {} }, {
      enabled: true,
      unseen: 0,
      onOpenShelf: () => {
        opened += 1;
      },
    });
    const row = root.querySelector("#host-shelf-row");
    expect(row?.querySelector(".session-name")?.textContent).toBe("Shelf");
    expect(row?.querySelector(".session-sub")?.textContent).toBe(
      "Files from the host and its sessions",
    );
    expect(root.querySelector<HTMLElement>("#shelf-row-badge")?.hidden).toBe(true);
    expect(root.querySelector(".session-files")).toBeNull();
    expect(root.querySelector(".session-files-count")).toBeNull();
    root.querySelector<HTMLButtonElement>("#host-shelf-row")?.click();
    expect(opened).toBe(1);
  });

  it("sessions-union-badge: the row badges the total unseen", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, [item()], NOW, { onOpen: () => {}, onNew: () => {} }, {
      enabled: true,
      unseen: 3,
      onOpenShelf: () => {},
    });
    const badge = root.querySelector<HTMLElement>("#shelf-row-badge");
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe("3");
  });

  it("sessions-union-empty: zero sessions keeps the row and the empty note", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, [], NOW, { onOpen: () => {}, onNew: () => {} }, {
      enabled: true,
      unseen: 0,
      onOpenShelf: () => {},
    });
    expect(root.querySelector("#host-shelf-row")).not.toBeNull();
    expect(root.querySelector("p.empty")?.textContent).toBe("No sessions on this host.");
  });

  it("sessions-union-off: no row without the feature", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, [item()], NOW, { onOpen: () => {}, onNew: () => {} }, {
      enabled: false,
      unseen: 0,
      onOpenShelf: () => {},
    });
    expect(root.querySelector("#host-shelf-row")).toBeNull();
  });

  it("tells a guest what an empty grant means", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const callbacks = {
      onOpen: () => {},
      onNew: () => {},
    };
    renderSessions(root, [], NOW, callbacks, undefined, true, true);
    expect(root.querySelector("p.empty")?.textContent).toBe("No sessions shared with you.");
    renderSessions(root, [], NOW, callbacks, undefined, false, true);
    expect(root.querySelector("p.empty")?.textContent).toBe("Connecting to the host…");
  });

  it("shows the badge dot and the one-line entry for each kind", () => {
    const cases = {
      approval_needed: "Needs your approval",
      review_ready: "Board ready",
      finished: "Render finished",
    } as const;
    for (const [kind, title] of Object.entries(cases)) {
      const notified = new Map<string, SessionNotify>([
        ["s1", { title, body: "Board ready", kind: kind as SessionNotify["kind"], at: NOW }],
      ]);
      const { root } = render([item(), item({ id: "s2", name: "plain" })], notified);
      const row = root.querySelector('[data-session="s1"]');
      expect(row?.querySelector(".notify-dot")).not.toBeNull();
      expect(row?.querySelector(".session-notify")?.textContent).toBe(`${title} — Board ready`);
      const plain = root.querySelector('[data-session="s2"]');
      expect(plain?.querySelector(".notify-dot")).toBeNull();
      expect(plain?.querySelector(".session-notify")).toBeNull();
    }
  });

  it("clears the badge when the session is opened", () => {
    const store = new SessionStore();
    store.replace([item()]);
    store.setNotify("s1", {
      title: "Render finished",
      body: "done",
      kind: "finished",
      at: NOW,
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, store.list(), NOW, { onOpen: () => {}, onNew: () => {} }, undefined, true, false, store.notifies);
    expect(root.querySelector(".notify-dot")).not.toBeNull();
    // Opening the session is what clears it: the next paint has no badge.
    store.clearNotify("s1");
    renderSessions(root, store.list(), NOW, { onOpen: () => {}, onNew: () => {} }, undefined, true, false, store.notifies);
    expect(root.querySelector(".notify-dot")).toBeNull();
    expect(root.querySelector(".session-notify")).toBeNull();
  });

  it("never badges a guest row: guests pass no notify map", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    renderSessions(root, [item()], NOW, { onOpen: () => {}, onNew: () => {} }, undefined, true, true);
    expect(root.querySelector(".notify-dot")).toBeNull();
    expect(root.querySelector(".session-notify")).toBeNull();
  });
});
