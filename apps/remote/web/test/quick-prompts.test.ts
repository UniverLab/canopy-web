// SPDX-License-Identifier: Apache-2.0
// The Quick tool and its prompts sheet: the quick_prompts list asked on
// every open, one tap sends one quick_prompt and closes on ok, a second tap
// while waiting sends nothing, the composing and other error answers stay on
// the sheet without a retry, the sheet closes three ways, and the Quick tool
// shows only when the host offers prompts and the person may write. The
// simulated host answers both requests too.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CatalogStore, emptyCatalog } from "../src/catalog.js";
import { createFakeQuickPrompts, FAKE_QUICK_PROMPTS } from "../src/fake-quick-prompts.js";
import {
  COMPOSING_MESSAGE,
  QuickPromptsSheet,
} from "../src/quick-prompts.js";
import {
  buildQuickPrompt,
  buildQuickPrompts,
  parseQuickPrompts,
} from "../src/protocol-quick.js";
import { SessionRoute } from "../src/session-route.js";
import { termControlsHtml, wireTermControls } from "../src/term-controls.js";
import type { TerminalFactory } from "../src/terminal.js";

const PROMPTS = [
  { name: "review", description: "Review the diff." },
  { name: "tests", description: "Run the suite." },
];

interface Harness {
  root: HTMLDivElement;
  sheet: QuickPromptsSheet;
  listReqs: string[];
  sent: { name: string; req: string }[];
  /** Answer the pending list request the way the host does. */
  answerList: (items?: { name: string; description: string }[]) => void;
}

function harness(opts?: { listOk?: boolean; promptOk?: boolean }): Harness {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const listReqs: string[] = [];
  const sent: { name: string; req: string }[] = [];
  const sheet = new QuickPromptsSheet({
    onList: (req) => {
      listReqs.push(req);
      return opts?.listOk ?? true;
    },
    onPrompt: (name, req) => {
      sent.push({ name, req });
      return opts?.promptOk ?? true;
    },
  });
  return {
    root,
    sheet,
    listReqs,
    sent,
    answerList: (items = PROMPTS) => {
      sheet.handleList(listReqs[listReqs.length - 1]!, items);
    },
  };
}

function rows(root: HTMLElement): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>("button.quick-prompt")];
}

function errorLine(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>("#quick-prompts-error")!;
}

describe("quick prompts protocol", () => {
  it("builds the list and send frames exactly", () => {
    expect(JSON.parse(buildQuickPrompts("r1"))).toEqual({ t: "quick_prompts", req: "r1" });
    expect(JSON.parse(buildQuickPrompt("r2", "s1", "review"))).toEqual({
      t: "quick_prompt",
      req: "r2",
      id: "s1",
      name: "review",
    });
  });

  it("keeps the host's order and drops malformed rows", () => {
    const parsed = parseQuickPrompts({
      t: "quick_prompts",
      req: "r1",
      items: [
        { name: "b", description: "second" },
        { name: "", description: "no name" },
        { name: "c" },
        { name: "a", description: "first in the list" },
      ],
    });
    expect(parsed).toEqual({
      req: "r1",
      items: [
        { name: "b", description: "second" },
        { name: "a", description: "first in the list" },
      ],
    });
  });

  it("ignores other frames", () => {
    expect(parseQuickPrompts({ t: "catalog", req: "r1", items: [] })).toBeNull();
    expect(parseQuickPrompts({ t: "quick_prompts", items: [] })).toBeNull();
  });
});

describe("quick prompts sheet", () => {
  let h: Harness;

  beforeEach(() => {
    h = harness();
  });

  afterEach(() => {
    h.sheet.close();
    h.root.remove();
  });

  it("asks the list on every open and shows the host's rows in order", () => {
    h.sheet.open(h.root);
    expect(h.listReqs).toHaveLength(1);
    h.answerList();
    expect(rows(h.root).map((row) => row.querySelector(".quick-prompt-name")!.textContent)).toEqual([
      "review",
      "tests",
    ]);
    expect(rows(h.root)[0]!.querySelector(".quick-prompt-desc")!.textContent).toBe("Review the diff.");

    h.sheet.close();
    h.sheet.open(h.root);
    expect(h.listReqs).toHaveLength(2);
    expect(h.listReqs[1]).not.toBe(h.listReqs[0]);
  });

  it("sends one tap once and closes when the host accepts it", () => {
    h.sheet.open(h.root);
    h.answerList();
    rows(h.root)[1]!.click();
    expect(h.sent).toEqual([{ name: "tests", req: expect.any(String) }]);
    expect(h.sheet.isOpen).toBe(true);
    h.sheet.handleOk(h.sent[0]!.req);
    expect(h.sheet.isOpen).toBe(false);
  });

  it("sends nothing on a second tap while the send waits", () => {
    h.sheet.open(h.root);
    h.answerList();
    rows(h.root)[0]!.click();
    rows(h.root)[0]!.click();
    rows(h.root)[1]!.click();
    expect(h.sent).toHaveLength(1);
  });

  it("answers composing with the finish-or-clear line and never retries", () => {
    h.sheet.open(h.root);
    h.answerList();
    rows(h.root)[0]!.click();
    const req = h.sent[0]!.req;
    expect(h.sheet.handleError("the line is in use", req, "composing")).toBe(true);
    expect(h.sheet.isOpen).toBe(true);
    expect(errorLine(h.root).textContent).toBe(COMPOSING_MESSAGE);
    expect(errorLine(h.root).textContent).toBe("Finish or clear the text you are writing first.");
    expect(h.sent).toHaveLength(1);
  });

  it("shows any other error's message and lets the person tap again", () => {
    h.sheet.open(h.root);
    h.answerList();
    rows(h.root)[0]!.click();
    h.sheet.handleError("no such session", h.sent[0]!.req, "not_found");
    expect(errorLine(h.root).textContent).toBe("no such session");
    expect(errorLine(h.root).hidden).toBe(false);
    rows(h.root)[0]!.click();
    expect(h.sent).toHaveLength(2);
  });

  it("ignores an answer to another request", () => {
    h.sheet.open(h.root);
    h.answerList();
    rows(h.root)[0]!.click();
    expect(h.sheet.handleOk("someone-else")).toBe(false);
    expect(h.sheet.isOpen).toBe(true);
  });

  it("closes with the close button, Escape and a tap outside the panel", () => {
    const overlay = (): HTMLElement => h.root.querySelector<HTMLElement>('[data-sheet="quick-prompts"]')!;
    h.sheet.open(h.root);
    h.root.querySelector<HTMLButtonElement>("#quick-prompts-close")!.click();
    expect(h.sheet.isOpen).toBe(false);

    h.sheet.open(h.root);
    overlay().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(h.sheet.isOpen).toBe(false);

    h.sheet.open(h.root);
    overlay().click();
    expect(h.sheet.isOpen).toBe(false);
  });

  it("says not connected when the list cannot be sent", () => {
    h.sheet.close();
    h.root.remove();
    h = harness({ listOk: false });
    h.sheet.open(h.root);
    expect(errorLine(h.root).textContent).toBe("Not connected");
  });
});

describe("simulated host quick prompts", () => {
  it("answers the list in the host's order and an ok for a known name", () => {
    const frames: unknown[] = [];
    const fake = createFakeQuickPrompts({ deliver: (frame) => frames.push(frame) });
    expect(fake.handle({ t: "quick_prompts", req: "r1" })).toBe(true);
    expect(frames[0]).toEqual({ t: "quick_prompts", req: "r1", items: FAKE_QUICK_PROMPTS });
    expect(fake.handle({ t: "quick_prompt", req: "r2", id: "s1", name: FAKE_QUICK_PROMPTS[0]!.name })).toBe(true);
    expect(frames[1]).toEqual({ t: "ok", req: "r2" });
  });

  it("answers composing once when asked, then accepts again", () => {
    const frames: unknown[] = [];
    const fake = createFakeQuickPrompts({ deliver: (frame) => frames.push(frame) });
    fake.failNext("composing", "busy");
    fake.handle({ t: "quick_prompt", req: "r1", id: "s1", name: "review" });
    expect(frames[0]).toEqual({ t: "error", req: "r1", code: "composing", message: "busy" });
    fake.handle({ t: "quick_prompt", req: "r2", id: "s1", name: "review" });
    expect(frames[1]).toEqual({ t: "ok", req: "r2" });
  });

  it("refuses an unknown name", () => {
    const frames: unknown[] = [];
    const fake = createFakeQuickPrompts({ deliver: (frame) => frames.push(frame) });
    fake.handle({ t: "quick_prompt", req: "r1", id: "s1", name: "nope" });
    expect(frames[0]).toMatchObject({ t: "error", req: "r1", code: "not_found" });
  });
});

describe("Quick tool gate", () => {
  let root: HTMLDivElement;
  let cleanups: (() => void)[];

  const setup = (opts: { quick: boolean; guest?: boolean; catalog?: CatalogStore }): SessionRoute => {
    const factory = (() => {
      throw new Error("no terminal in this test");
    }) as unknown as TerminalFactory;
    const catalog = opts.catalog ?? new CatalogStore();
    catalog.replace({ ...emptyCatalog(), quick_prompts: opts.quick });
    return new SessionRoute(
      root,
      { terminalFactory: factory, shelf: null, catalog, guest: opts.guest },
      {
        onKeyPress: () => {},
        onTerminalInput: () => {},
        onControlSize: () => {},
        onReleaseSize: () => {},
        onKill: () => false,
        onLeaveSession: () => {},
        onAttach: () => {},
        onDetach: () => {},
      },
      {
        header: () => "",
        banner: () => "",
        wireBanner: () => {},
        route: () => "session",
        openBuilder: () => {},
        openQuickPrompts: () => {},
        openCopy: () => {},
      },
    );
  };

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    cleanups = [];
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    root.remove();
    document.body.innerHTML = "";
  });

  const quickButton = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>("#term-quickinput")!;

  it("is absent from the markup unless the host offers quick prompts", () => {
    const hiddenTool = (quick: boolean): boolean => {
      const holder = document.createElement("div");
      holder.innerHTML = termControlsHtml(quick);
      return holder.querySelector("#term-quickinput")!.hasAttribute("hidden");
    };
    expect(hiddenTool(false)).toBe(true);
    expect(hiddenTool(true)).toBe(false);
    expect(termControlsHtml(false)).toContain('aria-label="Quick prompts"');
  });

  it("calls onQuick when the tool is tapped", () => {
    root.innerHTML = termControlsHtml(true);
    let opened = 0;
    wireTermControls({
      root,
      sessionId: () => null,
      terminalView: () => null,
      onControlSize: () => {},
      onReleaseSize: () => {},
      onLocalSize: () => {},
      onBuilder: () => {},
      onQuick: () => {
        opened += 1;
      },
      onCopy: () => {},
      onPaste: () => {},
    }).dispose();
    quickButton().click();
    expect(opened).toBe(1);
  });

  it("shows the tool when the host offers prompts and the person may write", () => {
    const route = setup({ quick: true });
    route.open("s1", "build");
    route.render();
    expect(quickButton().hidden).toBe(false);
    route.dispose();
  });

  it("keeps the tool out when the host does not offer prompts", () => {
    const route = setup({ quick: false });
    route.open("s1", "build");
    route.render();
    expect(quickButton().hidden).toBe(true);
    route.dispose();
  });

  it("keeps the tool out from a guest even when the host offers prompts", () => {
    const route = setup({ quick: true, guest: true });
    route.open("s1", "build");
    route.render();
    expect(quickButton().hidden).toBe(true);
    route.dispose();
  });

  it("reveals the tool when a catalog that offers prompts lands after the render", () => {
    const catalog = new CatalogStore();
    const route = setup({ quick: false, catalog });
    route.open("s1", "build");
    route.render();
    expect(quickButton().hidden).toBe(true);
    catalog.replace({ ...emptyCatalog(), quick_prompts: true });
    expect(quickButton().hidden).toBe(false);
    route.dispose();
  });
});
