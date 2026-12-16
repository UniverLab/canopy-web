// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Builder } from "../src/builder.js";
import { CatalogStore } from "../src/catalog.js";
import { DRAFT_STORAGE_KEY, saveDraft } from "../src/draft.js";
import type { SectionKind } from "../src/draft.js";
import type { PromptDraft } from "../src/protocol.js";
import type { Catalog } from "../src/protocol.js";
import { FakeStorage } from "./fakes.js";

const CATALOG: Catalog = {
  clis: [{ cli: "muse", label: "Muse", models: ["spark"] }],
  projects: [
    { name: "demo", path: "/home/u/demo" },
    { name: "other", path: "/home/u/other" },
  ],
  presets: [
    { name: "review", preview: "Review the diff." },
    { name: "plan", preview: "Plan it first." },
  ],
  skills: [
    { name: "tdd", label: "TDD" },
    { name: "docs", label: "Docs" },
  ],
};

const STORED: PromptDraft = {
  sections: [
    { title: "goal", content: "ship it" },
    { title: "instruction", content: "" },
  ],
  preset: "review",
  skills: ["tdd"],
  project: "demo",
};

describe("Builder", () => {
  let root: HTMLDivElement;
  let catalog: CatalogStore;
  let builder: Builder;
  let storage: FakeStorage;
  let composed: { draft: PromptDraft; req: string }[];
  let sends: { draft: PromptDraft; req: string }[];
  let typed: { text: string; req: string }[];
  let schedules: { draft: PromptDraft; fireAt: string; req: string }[];
  let lists: string[];
  let cancels: { scheduleId: string; req: string }[];
  let connected: boolean;

  const query = <T extends Element>(selector: string): T => {
    const el = root.querySelector(selector);
    if (!el) {
      throw new Error(`missing ${selector}`);
    }
    return el as T;
  };

  const open = (): void => {
    builder.open(root);
  };

  const setContent = (selector: string, value: string): void => {
    const el = query<HTMLTextAreaElement>(selector);
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const setKind = (index: number, kind: SectionKind): void => {
    const el = query<HTMLSelectElement>(`.section-kind[data-index="${index}"]`);
    el.value = kind;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const select = (selector: string, value: string): void => {
    const el = query<HTMLSelectElement>(selector);
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const addKind = (kind: SectionKind): void => {
    select("#builder-add-section", kind);
  };

  const toggle = (name: string): void => {
    const box = [...root.querySelectorAll<HTMLInputElement>(".builder-skill")].find(
      (input) => input.value === name,
    );
    if (!box) {
      throw new Error(`missing skill ${name}`);
    }
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const kinds = (): string[] =>
    [...root.querySelectorAll<HTMLSelectElement>(".section-kind")].map((select) => select.value);

  const contents = (): string[] =>
    [...root.querySelectorAll<HTMLTextAreaElement>(".section-content")].map((area) => area.value);

  const stored = (): PromptDraft | null => {
    const raw = storage.getItem(DRAFT_STORAGE_KEY);
    return raw === null ? null : (JSON.parse(raw) as PromptDraft);
  };

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    catalog = new CatalogStore();
    catalog.replace(CATALOG);
    storage = new FakeStorage();
    composed = [];
    sends = [];
    typed = [];
    schedules = [];
    lists = [];
    cancels = [];
    connected = true;
    builder = new Builder(
      catalog,
      {
        onCompose: (draft, req) => {
          composed.push({ draft, req });
          return connected;
        },
        onSend: (draft, req) => {
          sends.push({ draft, req });
          return connected;
        },
        onSendTyped: (text, req) => {
          typed.push({ text, req });
          return connected;
        },
        onSchedule: (draft, fireAt, req) => {
          schedules.push({ draft, fireAt, req });
          return connected;
        },
        onScheduledList: (req) => {
          lists.push(req);
          return connected;
        },
        onScheduledCancel: (scheduleId, req) => {
          cancels.push({ scheduleId, req });
          return connected;
        },
      },
      storage,
    );
  });

  afterEach(() => {
    builder.close();
    root.remove();
    document.body.innerHTML = "";
  });

  it("opens with one Instruction section and no free title field", () => {
    open();
    expect(builder.isOpen).toBe(true);
    expect(root.querySelectorAll(".builder-section")).toHaveLength(1);
    expect(kinds()).toEqual(["instruction"]);
    expect(root.querySelectorAll(".section-title")).toHaveLength(0);
    expect(query<HTMLSelectElement>("#builder-preset").value).toBe("");
    expect(query<HTMLSelectElement>("#builder-project").value).toBe("");
  });

  it("loads the saved draft, including kinds, preset preview and skills", () => {
    saveDraft(STORED, storage);
    open();
    expect(kinds()).toEqual(["goal", "instruction"]);
    expect(contents()).toEqual(["ship it", ""]);
    expect(query<HTMLSelectElement>("#builder-preset").value).toBe("review");
    expect(query("#builder-preset-preview").textContent).toBe("Review the diff.");
    expect(query<HTMLSelectElement>("#builder-project").value).toBe("demo");
    const skills = [...root.querySelectorAll<HTMLInputElement>(".builder-skill")];
    expect(skills.map((box) => box.value)).toEqual(["tdd", "docs"]);
    expect(skills.map((box) => box.checked)).toEqual([true, false]);
  });

  it("loads a legacy free-title draft with kinds derived from the titles", () => {
    storage.setItem(
      DRAFT_STORAGE_KEY,
      JSON.stringify({
        sections: [
          { title: "Goal", content: "ship it" },
          { title: "Notes", content: "keep" },
        ],
        skills: [],
      }),
    );
    open();
    expect(kinds()).toEqual(["goal", "instruction"]);
    expect(contents()).toEqual(["ship it", "keep"]);
    expect(query<HTMLElement>("#builder-error").hidden).toBe(true);
  });

  it("starts fresh with an error when the saved draft is unreadable", () => {
    storage.setItem(DRAFT_STORAGE_KEY, "{not json");
    open();
    expect(kinds()).toEqual(["instruction"]);
    const error = query("#builder-error");
    expect(error.textContent).toBe("Saved draft was unreadable; started fresh.");
    expect((error as HTMLElement).hidden).toBe(false);
  });

  it("appends the kind chosen in the Add section menu", () => {
    open();
    const menu = query<HTMLSelectElement>("#builder-add-section");
    expect(menu.value).toBe("");
    expect([...menu.options].map((option) => option.value)).toEqual([
      "",
      "goal",
      "context",
      "instruction",
      "resources",
      "constraints",
      "tools",
    ]);
    expect([...menu.options].map((option) => option.textContent)).toEqual([
      "Choose kind…",
      "Goal",
      "Context",
      "Instruction",
      "Resources",
      "Constraints",
      "Tools",
    ]);

    // Re-choosing the placeholder adds nothing.
    select("#builder-add-section", "");
    expect(root.querySelectorAll(".builder-section")).toHaveLength(1);

    addKind("tools");
    expect(kinds()).toEqual(["instruction", "tools"]);
    expect(stored()?.sections.map((section) => section.title)).toEqual(["instruction", "tools"]);
    // Choosing re-renders, so the menu is back at its placeholder.
    expect(query<HTMLSelectElement>("#builder-add-section").value).toBe("");
  });

  it("changes a section's kind through its selector", () => {
    saveDraft(STORED, storage);
    open();
    setKind(1, "constraints");
    expect(kinds()).toEqual(["goal", "constraints"]);
    expect(stored()?.sections.map((section) => section.title)).toEqual(["goal", "constraints"]);
    // Content is untouched by the kind change.
    expect(contents()).toEqual(["ship it", ""]);
  });

  it("adds, moves and removes sections", () => {
    open();
    setContent(".section-content", "A");
    addKind("goal");
    expect(root.querySelectorAll(".builder-section")).toHaveLength(2);
    setContent('.section-content[data-index="1"]', "B");
    expect(kinds()).toEqual(["instruction", "goal"]);

    query<HTMLButtonElement>('.section-down[data-index="0"]').click();
    expect(kinds()).toEqual(["goal", "instruction"]);
    expect(contents()).toEqual(["B", "A"]);
    expect(stored()?.sections.map((section) => section.title)).toEqual(["goal", "instruction"]);

    query<HTMLButtonElement>('.section-up[data-index="1"]').click();
    expect(kinds()).toEqual(["instruction", "goal"]);

    query<HTMLButtonElement>('.section-remove[data-index="0"]').click();
    expect(kinds()).toEqual(["goal"]);
    expect(stored()?.sections.map((section) => section.title)).toEqual(["goal"]);
  });

  it("composes the wire draft with generated titles and shows the text read-only", () => {
    open();
    setContent(".section-content", "ship it");
    addKind("instruction");
    setContent('.section-content[data-index="1"]', "   ");
    addKind("goal");
    setContent('.section-content[data-index="2"]', "the goal");
    select("#builder-preset", "review");
    select("#builder-project", "demo");
    toggle("tdd");

    query<HTMLButtonElement>("#builder-preview").click();
    expect(composed).toHaveLength(1);
    expect(composed[0]?.draft).toEqual({
      sections: [
        { title: "instruction", content: "ship it" },
        { title: "goal", content: "the goal" },
      ],
      preset: "review",
      skills: ["tdd"],
      project: "demo",
    });

    const req = composed[0]?.req ?? "";
    expect(builder.handleComposed("other", "nope")).toBe(false);
    expect(builder.handleComposed(req, "# Goal\n\nship it")).toBe(true);
    const pre = query<HTMLElement>("#builder-composed");
    expect(pre.tagName).toBe("PRE");
    expect(pre.textContent).toBe("# Goal\n\nship it");
    expect(pre.hidden).toBe(false);
  });

  it("drops a stale preview when the draft changes", () => {
    open();
    query<HTMLButtonElement>("#builder-preview").click();
    builder.handleComposed(composed[0]?.req ?? "", "old text");
    expect(query<HTMLElement>("#builder-composed").hidden).toBe(false);
    setContent(".section-content", "new");
    expect(query<HTMLElement>("#builder-composed").hidden).toBe(true);
    expect(query("#builder-composed").textContent).toBe("");
    // A compose reply that lands after the edit is ignored.
    expect(builder.handleComposed(composed[0]?.req ?? "", "late text")).toBe(false);
    expect(query<HTMLElement>("#builder-composed").hidden).toBe(true);
  });

  it("drops a stale preview when a kind changes", () => {
    open();
    setContent(".section-content", "words");
    query<HTMLButtonElement>("#builder-preview").click();
    builder.handleComposed(composed[0]?.req ?? "", "old text");
    setKind(0, "goal");
    expect(query<HTMLElement>("#builder-composed").hidden).toBe(true);
  });

  it("sends the draft to the open session and clears it on the matching ok", () => {
    open();
    setKind(0, "goal");
    setContent(".section-content", "ship it");
    select("#builder-project", "demo");
    toggle("docs");
    query<HTMLButtonElement>("#builder-send").click();
    expect(sends).toHaveLength(1);
    expect(sends[0]?.draft).toEqual({
      sections: [{ title: "goal", content: "ship it" }],
      skills: ["docs"],
      project: "demo",
    });
    const req = sends[0]?.req ?? "";
    expect(builder.handleOk("other")).toBe(false);
    expect(builder.isOpen).toBe(true);
    expect(builder.handleOk(req)).toBe(true);
    expect(builder.isOpen).toBe(false);
    expect(storage.getItem(DRAFT_STORAGE_KEY)).toBeNull();

    // A new draft starts over with one Instruction section.
    open();
    expect(kinds()).toEqual(["instruction"]);
    const skills = [...root.querySelectorAll<HTMLInputElement>(".builder-skill")];
    expect(skills.every((box) => !box.checked)).toBe(true);
    expect(query<HTMLSelectElement>("#builder-preset").value).toBe("");
    expect(query<HTMLSelectElement>("#builder-project").value).toBe("");
  });

  it("keeps the draft across closing and reopening", () => {
    open();
    setKind(0, "goal");
    setContent(".section-content", "keep me");
    select("#builder-preset", "plan");
    expect(stored()?.preset).toBe("plan");
    query<HTMLButtonElement>("#builder-close").click();
    expect(builder.isOpen).toBe(false);
    expect(storage.getItem(DRAFT_STORAGE_KEY)).not.toBeNull();

    open();
    expect(kinds()).toEqual(["goal"]);
    expect(query<HTMLTextAreaElement>(".section-content").value).toBe("keep me");
    expect(query<HTMLSelectElement>("#builder-preset").value).toBe("plan");
    expect(query("#builder-preset-preview").textContent).toBe("Plan it first.");
  });

  it("keeps the draft in memory even when storage denies writes", () => {
    storage.failWrites = true;
    open();
    setKind(0, "goal");
    query<HTMLButtonElement>("#builder-close").click();
    open();
    expect(kinds()).toEqual(["goal"]);
    expect(storage.getItem(DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("shows skill names the catalog still lists plus draft extras", () => {
    saveDraft({ sections: [], skills: ["tdd", "legacy"] }, storage);
    open();
    const boxes = [...root.querySelectorAll<HTMLInputElement>(".builder-skill")];
    expect(boxes.map((box) => box.value)).toEqual(["tdd", "docs", "legacy"]);
    expect(boxes.map((box) => box.checked)).toEqual([true, false, true]);
    toggle("legacy");
    expect(stored()?.skills).toEqual(["tdd"]);
  });

  it("shows unknown preset, skill and project errors beside their fields", () => {
    open();
    setContent(".section-content", "words");
    query<HTMLButtonElement>("#builder-preview").click();
    expect(builder.handleError("unknown preset: fast", composed[0]?.req ?? "", "unknown_preset")).toBe(
      true,
    );
    expect(query<HTMLElement>("#builder-preset-error").hidden).toBe(false);
    expect(query("#builder-preset-error").textContent).toBe("unknown preset: fast");

    query<HTMLButtonElement>("#builder-send").click();
    builder.handleError("unknown skill: tdd", sends[0]?.req ?? "", "unknown_skill");
    expect(query<HTMLElement>("#builder-skills-error").hidden).toBe(false);
    expect(query("#builder-skills-error").textContent).toBe("unknown skill: tdd");

    query<HTMLButtonElement>("#builder-send").click();
    builder.handleError("unknown project demo", sends[1]?.req ?? "", "unknown_project");
    expect(query<HTMLElement>("#builder-project-error").hidden).toBe(false);

    query<HTMLButtonElement>("#builder-send").click();
    builder.handleError("internal trouble", sends[2]?.req ?? "", "internal");
    expect(query<HTMLElement>("#builder-error").hidden).toBe(false);
    expect(query("#builder-error").textContent).toBe("internal trouble");

    // A stale reply is ignored.
    expect(builder.handleError("late", "no-such-req", "internal")).toBe(false);
    // The form keeps its draft on error.
    expect(builder.isOpen).toBe(true);
    expect(kinds()).toEqual(["instruction"]);
  });

  it("keeps a draft preset and project the catalog no longer lists selectable", () => {
    saveDraft({ sections: [], skills: [], preset: "gone", project: "gone-project" }, storage);
    open();
    const preset = query<HTMLSelectElement>("#builder-preset");
    expect(preset.value).toBe("gone");
    expect([...preset.options].map((option) => option.value)).toEqual(["", "review", "plan", "gone"]);
    expect(preset.selectedOptions[0]?.textContent).toBe("gone (not in catalog)");
    const project = query<HTMLSelectElement>("#builder-project");
    expect(project.value).toBe("gone-project");
    expect([...project.options].map((option) => option.value)).toEqual([
      "",
      "demo",
      "other",
      "gone-project",
    ]);

    // Choosing the empty option clears them, so the next send no longer
    // carries the values the host just rejected.
    select("#builder-preset", "");
    select("#builder-project", "");
    expect(query<HTMLSelectElement>("#builder-preset").value).toBe("");
    expect(query<HTMLSelectElement>("#builder-project").value).toBe("");
    query<HTMLButtonElement>("#builder-send").click();
    expect(sends[0]?.draft).toEqual({ sections: [], skills: [] });
  });

  it("says so when the sheet is not connected", () => {
    connected = false;
    open();
    query<HTMLButtonElement>("#builder-preview").click();
    expect(query("#builder-error").textContent).toBe("Not connected");
    query<HTMLButtonElement>("#builder-send").click();
    expect(query("#builder-error").textContent).toBe("Not connected");
    expect(composed).toHaveLength(1);
    expect(sends).toHaveLength(1);
  });

  it("shows the preset preview when the preset changes", () => {
    open();
    expect(query("#builder-preset-preview").textContent).toBe("");
    select("#builder-preset", "review");
    expect(query("#builder-preset-preview").textContent).toBe("Review the diff.");
    select("#builder-preset", "");
    expect(query("#builder-preset-preview").textContent).toBe("");
  });

  const localInputValue = (date: Date): string => {
    const pad = (n: number): string => String(n).padStart(2, "0");
    return (
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
      `T${pad(date.getHours())}:${pad(date.getMinutes())}`
    );
  };

  const openScheduleRow = (): void => {
    query<HTMLButtonElement>("#builder-schedule").click();
  };

  const confirmSchedule = (value: string): void => {
    query<HTMLInputElement>("#builder-schedule-at").value = value;
    query<HTMLButtonElement>("#builder-schedule-confirm").click();
  };

  it("loads the pending schedules when the sheet opens", () => {
    open();
    expect(lists).toHaveLength(1);
    expect(root.querySelector("#builder-scheduled")).toBeNull();
    expect(builder.handleScheduledList("other", [])).toBe(false);
    expect(
      builder.handleScheduledList(lists[0] ?? "", [
        { id: "ss-1", fireAt: "2030-01-01T09:00:00.000Z", preview: "review the diff" },
      ]),
    ).toBe(true);
    expect(query("#builder-scheduled h3").textContent).toBe("Scheduled for this session");
    expect(root.querySelectorAll(".scheduled-item")).toHaveLength(1);
  });

  it("reveals the schedule row preset to one hour from now", () => {
    open();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    openScheduleRow();
    const input = query<HTMLInputElement>("#builder-schedule-at");
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(false);
    expect(new Date(input.value).getTime() - Date.now()).toBeGreaterThan(59 * 60 * 1000);
    expect(new Date(input.value).getTime() - Date.now()).toBeLessThan(61 * 60 * 1000);
    expect(Date.now() - new Date(input.getAttribute("min") ?? "").getTime()).toBeLessThan(120 * 1000);
    query<HTMLButtonElement>("#builder-schedule-dismiss").click();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    expect(schedules).toHaveLength(0);
  });

  it("schedules the draft, clears it, and refreshes the list on success", () => {
    open();
    setKind(0, "goal");
    setContent(".section-content", "water the plants");
    toggle("tdd");
    openScheduleRow();
    const value = localInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
    confirmSchedule(value);
    expect(schedules).toHaveLength(1);
    expect(schedules[0]?.draft).toEqual({
      sections: [{ title: "goal", content: "water the plants" }],
      skills: ["tdd"],
    });
    expect(schedules[0]?.fireAt).toBe(new Date(value).toISOString());
    const req = schedules[0]?.req ?? "";
    expect(builder.handleScheduled("other", { id: "ss-1", fireAt: value, preview: "" })).toBe(false);
    expect(
      builder.handleScheduled(req, {
        id: "ss-1",
        fireAt: schedules[0]?.fireAt ?? "",
        preview: "water the plants",
      }),
    ).toBe(true);
    // The sheet stays open with a fresh default section and a status line.
    expect(builder.isOpen).toBe(true);
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    const status = query("#builder-schedule-status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe(
      `Scheduled for ${new Date(schedules[0]?.fireAt ?? "").toLocaleString()}`,
    );
    expect(kinds()).toEqual(["instruction"]);
    expect(contents()).toEqual([""]);
    expect(storage.getItem(DRAFT_STORAGE_KEY)).toBeNull();
    expect(lists).toHaveLength(2);
  });

  it("refuses an empty or past time without sending a frame", () => {
    open();
    setContent(".section-content", "keep me");
    openScheduleRow();
    confirmSchedule("");
    expect(schedules).toHaveLength(0);
    expect(query("#builder-error").textContent).toBe("Choose a date and time first.");
    confirmSchedule(localInputValue(new Date(Date.now() - 60 * 60 * 1000)));
    expect(schedules).toHaveLength(0);
    expect(query("#builder-error").textContent).toBe("Pick a time in the future.");
    expect(query<HTMLTextAreaElement>(".section-content").value).toBe("keep me");
  });

  it("keeps the draft when scheduling fails", () => {
    open();
    setContent(".section-content", "keep me");
    openScheduleRow();
    confirmSchedule(localInputValue(new Date(Date.now() + 60 * 60 * 1000)));
    expect(schedules).toHaveLength(1);
    expect(builder.handleError("host is gone", schedules[0]?.req ?? "", "delivery_failed")).toBe(true);
    expect(query("#builder-error").textContent).toBe("host is gone");
    expect(builder.isOpen).toBe(true);
    expect(query<HTMLTextAreaElement>(".section-content").value).toBe("keep me");
    expect(stored()?.sections).toHaveLength(1);
  });

  it("shows an old host's list error as the sheet error, never a crash", () => {
    open();
    expect(builder.handleError("unknown frame: scheduled_list", lists[0] ?? "", "unknown_frame")).toBe(
      true,
    );
    expect(query("#builder-error").textContent).toBe("unknown frame: scheduled_list");
    expect(root.querySelector("#builder-scheduled")).toBeNull();
    expect(builder.handleError("late", "no-such-req", "internal")).toBe(false);
  });

  it("renders scheduled previews as text, never markup", () => {
    open();
    builder.handleScheduledList(lists[0] ?? "", [
      { id: "ss-9", fireAt: "2030-06-01T12:00:00.000Z", preview: '<img src=x onerror=alert(1)>' },
    ]);
    const item = query(".scheduled-item");
    expect(item.querySelector("img")).toBeNull();
    expect(item.querySelector(".scheduled-preview")?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(item.querySelector(".scheduled-when")?.textContent).toBe(
      new Date("2030-06-01T12:00:00.000Z").toLocaleString(),
    );
    expect(item.querySelector("button")?.dataset.scheduleId).toBe("ss-9");
  });

  it("cancels a schedule and drops its row on the ok", () => {
    open();
    builder.handleScheduledList(lists[0] ?? "", [
      { id: "ss-1", fireAt: "2030-01-01T09:00:00.000Z", preview: "first" },
      { id: "ss-2", fireAt: "2030-01-02T09:00:00.000Z", preview: "second" },
    ]);
    expect(root.querySelectorAll(".scheduled-item")).toHaveLength(2);
    query<HTMLButtonElement>('button[data-schedule-id="ss-1"]').click();
    expect(cancels).toEqual([{ scheduleId: "ss-1", req: cancels[0]?.req ?? "" }]);
    expect(builder.handleOk("other")).toBe(false);
    expect(root.querySelectorAll(".scheduled-item")).toHaveLength(2);
    expect(builder.handleOk(cancels[0]?.req ?? "")).toBe(true);
    expect(root.querySelectorAll(".scheduled-item")).toHaveLength(1);
    expect(query(".scheduled-preview").textContent).toBe("second");
    expect(lists).toHaveLength(2);
  });

  it("keeps the row when cancelling fails", () => {
    open();
    builder.handleScheduledList(lists[0] ?? "", [
      { id: "ss-1", fireAt: "2030-01-01T09:00:00.000Z", preview: "first" },
    ]);
    query<HTMLButtonElement>('button[data-schedule-id="ss-1"]').click();
    expect(builder.handleError("host is gone", cancels[0]?.req ?? "", "delivery_failed")).toBe(true);
    expect(query("#builder-error").textContent).toBe("host is gone");
    expect(root.querySelectorAll(".scheduled-item")).toHaveLength(1);
  });

  it("says so when scheduling without a connection", () => {
    connected = false;
    open();
    expect(query("#builder-error").textContent).toBe("Not connected");
    setContent(".section-content", "words");
    openScheduleRow();
    confirmSchedule(localInputValue(new Date(Date.now() + 60 * 60 * 1000)));
    expect(schedules).toHaveLength(1);
    expect(query("#builder-error").textContent).toBe("Not connected");
  });

  it("hides Send in scheduling mode and puts the date above the actions", () => {
    open();
    setContent(".section-content", "keep me");
    openScheduleRow();
    // No button sends immediately while scheduling.
    expect(root.querySelector("#builder-send")).toBeNull();
    expect(root.querySelector("#builder-schedule")).toBeNull();
    const form = query("#builder-form");
    const row = query("#builder-schedule-row");
    const actions = query("#builder-form .sheet-actions");
    expect(form.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The only primary button schedules, naming the delivery time.
    const primaries = [...actions.querySelectorAll("button.primary")];
    expect(primaries.map((button) => button.id)).toEqual(["builder-schedule-confirm"]);
    expect(query("#builder-schedule-confirm").textContent).toBe(
      `Schedule for ${new Date(query<HTMLInputElement>("#builder-schedule-at").value).toLocaleString()}`,
    );
    // Leaving brings back Send with the draft untouched.
    query<HTMLButtonElement>("#builder-schedule-dismiss").click();
    expect(query<HTMLButtonElement>("#builder-send").textContent).toBe("Send");
    expect(query<HTMLTextAreaElement>(".section-content").value).toBe("keep me");
  });

  it("updates the schedule label when the date changes", () => {
    open();
    openScheduleRow();
    const input = query<HTMLInputElement>("#builder-schedule-at");
    const value = localInputValue(new Date(Date.now() + 3 * 60 * 60 * 1000));
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(query("#builder-schedule-confirm").textContent).toBe(
      `Schedule for ${new Date(value).toLocaleString()}`,
    );
    // A picker commit fires change without input; the label follows it too.
    const picked = localInputValue(new Date(Date.now() + 4 * 60 * 60 * 1000));
    input.value = picked;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(query("#builder-schedule-confirm").textContent).toBe(
      `Schedule for ${new Date(picked).toLocaleString()}`,
    );
  });

  it("submits a schedule, never a send, from the keyboard while scheduling", () => {
    open();
    setContent(".section-content", "words");
    openScheduleRow();
    const value = localInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
    query<HTMLInputElement>("#builder-schedule-at").value = value;
    query("#builder-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(schedules).toHaveLength(1);
    expect(sends).toHaveLength(0);
    expect(schedules[0]?.fireAt).toBe(new Date(value).toISOString());
  });

  it("shows empty and past times on the date field and sends nothing", () => {
    open();
    openScheduleRow();
    query<HTMLInputElement>("#builder-schedule-at").value = "";
    query<HTMLButtonElement>("#builder-schedule-confirm").click();
    expect(schedules).toHaveLength(0);
    expect(sends).toHaveLength(0);
    const fieldError = query("#builder-schedule-error");
    expect((fieldError as HTMLElement).hidden).toBe(false);
    expect(fieldError.textContent).toBe("Choose a date and time first.");
    query<HTMLInputElement>("#builder-schedule-at").value = localInputValue(
      new Date(Date.now() - 60 * 60 * 1000),
    );
    query<HTMLButtonElement>("#builder-schedule-confirm").click();
    expect(schedules).toHaveLength(0);
    expect(sends).toHaveLength(0);
    expect((fieldError as HTMLElement).hidden).toBe(false);
    expect(query("#builder-schedule-error").textContent).toBe("Pick a time in the future.");
  });

  it("returns to normal mode with the confirmation after scheduling", () => {
    open();
    openScheduleRow();
    confirmSchedule(localInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000)));
    const req = schedules[0]?.req ?? "";
    expect(
      builder.handleScheduled(req, {
        id: "ss-7",
        fireAt: schedules[0]?.fireAt ?? "",
        preview: "words",
      }),
    ).toBe(true);
    expect(root.querySelector("#builder-send")).not.toBeNull();
    expect(root.querySelector("#builder-schedule-confirm")).toBeNull();
    expect(query("#builder-schedule-status").textContent).toBe(
      `Scheduled for ${new Date(schedules[0]?.fireAt ?? "").toLocaleString()}`,
    );
  });

  describe("Send as typed", () => {
    const typedBox = (): HTMLInputElement => query<HTMLInputElement>("#builder-typed");
    const typedReason = (): HTMLElement => query<HTMLElement>("#builder-typed-reason");
    const scheduleButton = (): HTMLButtonElement => query<HTMLButtonElement>("#builder-schedule");

    const armTyped = (): void => {
      const box = typedBox();
      box.checked = true;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    };

    // A fresh builder per case: the draft survives close and reopen, so a
    // shared builder would leak one case's sections into the next.
    const reopen = (): void => {
      builder.close();
      storage = new FakeStorage();
      builder = new Builder(
        catalog,
        {
          onCompose: (draft, req) => {
            composed.push({ draft, req });
            return connected;
          },
          onSend: (draft, req) => {
            sends.push({ draft, req });
            return connected;
          },
          onSendTyped: (text, req) => {
            typed.push({ text, req });
            return connected;
          },
          onSchedule: (draft, fireAt, req) => {
            schedules.push({ draft, fireAt, req });
            return connected;
          },
          onScheduledList: (req) => {
            lists.push(req);
            return connected;
          },
          onScheduledCancel: (scheduleId, req) => {
            cancels.push({ scheduleId, req });
            return connected;
          },
        },
        storage,
      );
      open();
    };

    it("offers the choice for one plain line", () => {
      open();
      setContent(".section-content", "/resume abc123");
      expect(typedBox().disabled).toBe(false);
      expect(typedReason().hidden).toBe(true);
    });

    it("disables the choice with a reason for every ineligible draft", () => {
      const cases: { name: string; setup: () => void; reason: string }[] = [
        {
          name: "empty draft",
          setup: () => {},
          reason: "Write one line first.",
        },
        {
          name: "two sections",
          setup: () => {
            setContent(".section-content", "one");
            addKind("goal");
            setContent('.section-content[data-index="1"]', "two");
          },
          reason: "Send as typed takes a single section.",
        },
        {
          name: "multiline section",
          setup: () => setContent(".section-content", "one\ntwo"),
          reason: "Send as typed takes a single line.",
        },
        {
          name: "preset",
          setup: () => {
            setContent(".section-content", "one");
            select("#builder-preset", "review");
          },
          reason: "Presets, skills and projects need the normal send.",
        },
        {
          name: "skills",
          setup: () => {
            setContent(".section-content", "one");
            toggle("tdd");
          },
          reason: "Presets, skills and projects need the normal send.",
        },
        {
          name: "project",
          setup: () => {
            setContent(".section-content", "one");
            select("#builder-project", "demo");
          },
          reason: "Presets, skills and projects need the normal send.",
        },
        {
          name: "reference",
          setup: () => setContent(".section-content", "see @alice"),
          reason: "References and attachments need the normal send.",
        },
        {
          name: "attachment chip",
          setup: () => setContent(".section-content", "Attachment: /home/u/a.txt"),
          reason: "References and attachments need the normal send.",
        },
      ];
      for (const { name, setup, reason } of cases) {
        reopen();
        setup();
        expect(typedBox().disabled, name).toBe(true);
        expect(typedReason().hidden, name).toBe(false);
        expect(typedReason().textContent, name).toBe(reason);
      }
    });

    it("sends the line with a carriage return and drops back to normal", () => {
      open();
      setContent(".section-content", "/resume abc123");
      armTyped();
      expect(typedBox().checked).toBe(true);
      expect(scheduleButton().disabled).toBe(true);
      expect(scheduleButton().title).toBe("Send as typed cannot be scheduled.");
      query<HTMLButtonElement>("#builder-send").click();
      expect(typed).toEqual([{ text: "/resume abc123\r", req: typed[0]?.req ?? "" }]);
      expect(sends).toHaveLength(0);
      // One shot: the next send is the normal draft send again.
      expect(typedBox().checked).toBe(false);
      expect(scheduleButton().disabled).toBe(false);
      expect(scheduleButton().title).toBe("");
      expect(builder.isOpen).toBe(true);
      query<HTMLButtonElement>("#builder-send").click();
      expect(sends).toHaveLength(1);
      expect(typed).toHaveLength(1);
    });

    it("keeps the draft when the typed send is not connected", () => {
      connected = false;
      open();
      setContent(".section-content", "/resume abc123");
      armTyped();
      query<HTMLButtonElement>("#builder-send").click();
      expect(typed).toHaveLength(1);
      expect(query("#builder-error").textContent).toBe("Not connected");
      expect(query<HTMLTextAreaElement>(".section-content").value).toBe("/resume abc123");
      expect(typedBox().checked).toBe(false);
    });

    it("disarms when the draft stops qualifying mid-edit", () => {
      open();
      setContent(".section-content", "/resume abc123");
      armTyped();
      expect(typedBox().checked).toBe(true);
      setContent(".section-content", "one\ntwo");
      expect(typedBox().checked).toBe(false);
      expect(typedBox().disabled).toBe(true);
      expect(scheduleButton().disabled).toBe(false);
    });

    it("forgets the armed choice on close and reopen", () => {
      open();
      setContent(".section-content", "/resume abc123");
      armTyped();
      query<HTMLButtonElement>("#builder-close").click();
      open();
      expect(typedBox().checked).toBe(false);
    });
  });
});
