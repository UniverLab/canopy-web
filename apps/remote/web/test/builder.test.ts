// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Builder } from "../src/builder.js";
import { COMPOSER_STORAGE_KEY } from "../src/builder-composer.js";
import { CatalogStore } from "../src/catalog.js";
import type { PromptDraft } from "../src/protocol.js";
import { FakeStorage } from "./fakes.js";

describe("Builder", () => {
  let root: HTMLDivElement;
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

  const setText = (value: string): void => {
    const el = query<HTMLTextAreaElement>("#builder-text");
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const armRaw = (): void => {
    const box = query<HTMLInputElement>("#builder-raw");
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const openChoice = (): void => {
    query<HTMLButtonElement>("#builder-send").click();
  };

  const sendNow = (): void => {
    query<HTMLButtonElement>("#builder-send-now").click();
  };

  const openScheduleRow = (): void => {
    query<HTMLButtonElement>("#builder-schedule").click();
  };

  const localInputValue = (date: Date): string => {
    const pad = (n: number): string => String(n).padStart(2, "0");
    return (
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
      `T${pad(date.getHours())}:${pad(date.getMinutes())}`
    );
  };

  const confirmSchedule = (value: string): void => {
    query<HTMLInputElement>("#builder-schedule-at").value = value;
    query<HTMLButtonElement>("#builder-schedule-confirm").click();
  };

  const storedText = (): string | null => storage.getItem(COMPOSER_STORAGE_KEY);

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    storage = new FakeStorage();
    composed = [];
    sends = [];
    typed = [];
    schedules = [];
    lists = [];
    cancels = [];
    connected = true;
    builder = new Builder(
      new CatalogStore(),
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

  it("shows only the textarea, the raw toggle and one Send button", () => {
    open();
    expect(builder.isOpen).toBe(true);
    expect(query("#builder-form").tagName).toBe("FORM");
    expect(query<HTMLTextAreaElement>("#builder-text").tagName).toBe("TEXTAREA");
    expect(query<HTMLInputElement>("#builder-raw").type).toBe("checkbox");
    expect(query<HTMLElement>("#builder-raw-reason").textContent).toBe("Raw takes a single line.");
    expect(query<HTMLButtonElement>("#builder-send").textContent).toBe("Send");
    // The old surface is gone: no preset picker, skills, project picker,
    // compose preview or preview button.
    expect(root.querySelector("#builder-preset")).toBeNull();
    expect(root.querySelector(".builder-skill")).toBeNull();
    expect(root.querySelector("#builder-skills")).toBeNull();
    expect(root.querySelector("#builder-project")).toBeNull();
    expect(root.querySelector("#builder-composed")).toBeNull();
    expect(root.querySelector("#builder-preview")).toBeNull();
  });

  it("disables raw with a reason until the text is one line", () => {
    open();
    const box = query<HTMLInputElement>("#builder-raw");
    expect(box.disabled).toBe(true);
    expect(query<HTMLElement>("#builder-raw-reason").hidden).toBe(false);
    expect(query<HTMLElement>("#builder-raw-reason").textContent).toBe("Raw takes a single line.");

    setText("one line");
    expect(query<HTMLInputElement>("#builder-raw").disabled).toBe(false);
    expect(query<HTMLElement>("#builder-raw-reason").hidden).toBe(true);

    setText("one\ntwo");
    expect(query<HTMLInputElement>("#builder-raw").disabled).toBe(true);
    expect(query<HTMLElement>("#builder-raw-reason").hidden).toBe(false);
    expect(query<HTMLElement>("#builder-raw-reason").textContent).toBe("Raw takes a single line.");
  });

  it("opens a choice dialog on Send without sending anything", () => {
    open();
    setText("ship it");
    openChoice();
    expect(query("#builder-choice").getAttribute("role")).toBe("dialog");
    // Send itself is gone while choosing, and nothing went out.
    expect(root.querySelector("#builder-send")).toBeNull();
    expect(sends).toHaveLength(0);
    expect(schedules).toHaveLength(0);
    expect(typed).toHaveLength(0);
    expect(query<HTMLButtonElement>("#builder-send-now").textContent).toBe("Send now");
    expect(query<HTMLButtonElement>("#builder-schedule").textContent).toBe("Schedule");

    // Back returns to the composer with the draft untouched.
    query<HTMLButtonElement>("#builder-choice-back").click();
    expect(root.querySelector("#builder-choice")).toBeNull();
    expect(query<HTMLButtonElement>("#builder-send").textContent).toBe("Send");
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("ship it");
    expect(sends).toHaveLength(0);
    expect(schedules).toHaveLength(0);
  });

  it("sends the text as a plain-text draft on Send now", () => {
    open();
    setText("ship it");
    openChoice();
    sendNow();
    expect(sends).toHaveLength(1);
    expect(sends[0]?.draft).toEqual({
      sections: [{ title: "instruction", content: "ship it" }],
      skills: [],
    });
    expect(typed).toHaveLength(0);
    const req = sends[0]?.req ?? "";
    expect(builder.handleOk("other")).toBe(false);
    expect(builder.isOpen).toBe(true);
    expect(builder.handleOk(req)).toBe(true);
    expect(builder.isOpen).toBe(false);
    expect(storedText()).toBeNull();

    // A new draft starts over empty.
    open();
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("");
    expect(query<HTMLInputElement>("#builder-raw").checked).toBe(false);
  });

  it("sends nothing on Send now for a blank draft", () => {
    open();
    setText("   ");
    openChoice();
    sendNow();
    expect(sends).toHaveLength(0);
    expect(typed).toHaveLength(0);
    expect(query("#builder-error").textContent).toBe("Write something first.");
    expect(builder.isOpen).toBe(true);
  });

  it("sends a single raw line via the input frame", () => {
    open();
    setText("/resume abc123");
    armRaw();
    expect(query<HTMLInputElement>("#builder-raw").checked).toBe(true);
    openChoice();
    sendNow();
    expect(typed).toEqual([{ text: "/resume abc123\r", req: typed[0]?.req ?? "" }]);
    expect(sends).toHaveLength(0);
    expect(schedules).toHaveLength(0);
    // No composed preview exists to carry the text.
    expect(composed).toHaveLength(0);
    // A raw send clears the composer like a normal send's ok does.
    expect(builder.isOpen).toBe(false);
    expect(storedText()).toBeNull();
  });

  it("disables Schedule while raw is on", () => {
    open();
    setText("/resume abc123");
    armRaw();
    openChoice();
    const schedule = query<HTMLButtonElement>("#builder-schedule");
    expect(schedule.disabled).toBe(true);
    expect(schedule.title).toBe("Send as typed cannot be scheduled.");
    // The disabled button opens no scheduling row.
    schedule.click();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    expect(root.querySelector("#builder-send-now")).not.toBeNull();
  });

  it("disarms raw when the text stops being one line", () => {
    open();
    setText("/resume abc123");
    armRaw();
    expect(query<HTMLInputElement>("#builder-raw").checked).toBe(true);
    setText("one\ntwo");
    const box = query<HTMLInputElement>("#builder-raw");
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
  });

  it("opening the schedule row disarms raw", () => {
    open();
    setText("/resume abc123");
    armRaw();
    openChoice();
    // Raw cannot be armed while scheduling: opening the row disarms it.
    // (Uncheck first: the test arms raw, then opens the row directly.)
    query<HTMLInputElement>("#builder-raw").checked = false;
    query<HTMLInputElement>("#builder-raw").dispatchEvent(new Event("change", { bubbles: true }));
    openScheduleRow();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(false);
    expect(query<HTMLInputElement>("#builder-raw").checked).toBe(false);
  });

  it("checking raw closes an open schedule row", () => {
    open();
    setText("ship it");
    openChoice();
    openScheduleRow();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(false);
    armRaw();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    expect(root.querySelector("#builder-send-now")).not.toBeNull();
  });

  it("keeps the draft across closing and reopening", () => {
    open();
    setText("/resume abc123");
    armRaw();
    expect(storedText()).not.toBeNull();
    query<HTMLButtonElement>("#builder-close").click();
    expect(builder.isOpen).toBe(false);

    open();
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("/resume abc123");
    expect(query<HTMLInputElement>("#builder-raw").checked).toBe(true);
  });

  it("keeps the draft in memory even when storage denies writes", () => {
    storage.failWrites = true;
    open();
    setText("keep me");
    query<HTMLButtonElement>("#builder-close").click();
    open();
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("keep me");
    expect(storedText()).toBeNull();
  });

  it("starts fresh with an error when the stored draft is unreadable", () => {
    storage.setItem(COMPOSER_STORAGE_KEY, "{not json");
    open();
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("");
    const error = query("#builder-error");
    expect(error.textContent).toBe("Saved draft was unreadable; started fresh.");
    expect((error as HTMLElement).hidden).toBe(false);
  });

  it("says so when the sheet is not connected", () => {
    connected = false;
    open();
    expect(query("#builder-error").textContent).toBe("Not connected");
    setText("words");
    openChoice();
    sendNow();
    expect(query("#builder-error").textContent).toBe("Not connected");
    expect(sends).toHaveLength(1);
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("words");
  });

  it("keeps the draft when the raw send is not connected", () => {
    connected = false;
    open();
    expect(query("#builder-error").textContent).toBe("Not connected");
    setText("/resume abc123");
    armRaw();
    openChoice();
    sendNow();
    expect(typed).toHaveLength(1);
    expect(query("#builder-error").textContent).toBe("Not connected");
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("/resume abc123");
    expect(builder.isOpen).toBe(true);
  });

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

  it("schedules through the choice dialog with no immediate send", () => {
    open();
    setText("water the plants");
    openChoice();
    // Choosing Schedule sends nothing yet.
    openScheduleRow();
    expect(schedules).toHaveLength(0);
    expect(sends).toHaveLength(0);
    // While scheduling, no button sends immediately, and Send is gone.
    expect(root.querySelector("#builder-send")).toBeNull();
    expect(root.querySelector("#builder-send-now")).toBeNull();
    expect(query("#builder-schedule-at").tagName).toBe("INPUT");
    const form = query("#builder-form");
    const row = query("#builder-schedule-row");
    const dialog = query("#builder-choice");
    expect(form.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_CONTAINS).toBeTruthy();
    // The only primary button schedules, naming the delivery time.
    const primaries = [...dialog.querySelectorAll("button.primary")];
    expect(primaries.map((button) => button.id)).toEqual(["builder-schedule-confirm"]);
    expect(query("#builder-schedule-confirm").textContent).toBe(
      `Schedule for ${new Date(query<HTMLInputElement>("#builder-schedule-at").value).toLocaleString()}`,
    );
    // Leaving brings back the choices with the draft untouched.
    query<HTMLButtonElement>("#builder-choice-back").click();
    expect(root.querySelector("#builder-schedule-confirm")).toBeNull();
    expect(root.querySelector("#builder-send-now")).not.toBeNull();
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("water the plants");
  });

  it("reveals the schedule row preset to one hour from now", () => {
    open();
    openChoice();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    openScheduleRow();
    const input = query<HTMLInputElement>("#builder-schedule-at");
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(false);
    expect(new Date(input.value).getTime() - Date.now()).toBeGreaterThan(59 * 60 * 1000);
    expect(new Date(input.value).getTime() - Date.now()).toBeLessThan(61 * 60 * 1000);
    expect(Date.now() - new Date(input.getAttribute("min") ?? "").getTime()).toBeLessThan(
      120 * 1000,
    );
    query<HTMLButtonElement>("#builder-choice-back").click();
    expect(query<HTMLElement>("#builder-schedule-row").hidden).toBe(true);
    expect(schedules).toHaveLength(0);
  });

  it("schedules the text, clears it, and refreshes the list on success", () => {
    open();
    setText("water the plants");
    openChoice();
    openScheduleRow();
    const value = localInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
    confirmSchedule(value);
    expect(schedules).toHaveLength(1);
    expect(schedules[0]?.draft).toEqual({
      sections: [{ title: "instruction", content: "water the plants" }],
      skills: [],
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
    // The sheet stays open with a fresh empty composer and a status line.
    expect(builder.isOpen).toBe(true);
    expect(root.querySelector("#builder-choice")).toBeNull();
    expect(query<HTMLButtonElement>("#builder-send").textContent).toBe("Send");
    const status = query("#builder-schedule-status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe(
      `Scheduled for ${new Date(schedules[0]?.fireAt ?? "").toLocaleString()}`,
    );
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("");
    expect(storedText()).toBeNull();
    expect(lists).toHaveLength(2);
  });

  it("refuses an empty or past time without sending a frame", () => {
    open();
    setText("keep me");
    openChoice();
    openScheduleRow();
    confirmSchedule("");
    expect(schedules).toHaveLength(0);
    expect(sends).toHaveLength(0);
    expect(query("#builder-error").textContent).toBe("Choose a date and time first.");
    confirmSchedule(localInputValue(new Date(Date.now() - 60 * 60 * 1000)));
    expect(schedules).toHaveLength(0);
    expect(sends).toHaveLength(0);
    expect(query("#builder-error").textContent).toBe("Pick a time in the future.");
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("keep me");
  });

  it("keeps the draft when scheduling fails", () => {
    open();
    setText("keep me");
    openChoice();
    openScheduleRow();
    confirmSchedule(localInputValue(new Date(Date.now() + 60 * 60 * 1000)));
    expect(schedules).toHaveLength(1);
    expect(builder.handleError("host is gone", schedules[0]?.req ?? "")).toBe(true);
    expect(query("#builder-error").textContent).toBe("host is gone");
    expect(builder.isOpen).toBe(true);
    expect(query<HTMLTextAreaElement>("#builder-text").value).toBe("keep me");
    expect(JSON.parse(storedText() ?? "{}").text).toBe("keep me");
  });

  it("shows an old host's list error as the sheet error, never a crash", () => {
    open();
    expect(builder.handleError("unknown frame: scheduled_list", lists[0] ?? "")).toBe(true);
    expect(query("#builder-error").textContent).toBe("unknown frame: scheduled_list");
    expect(root.querySelector("#builder-scheduled")).toBeNull();
    expect(builder.handleError("late", "no-such-req")).toBe(false);
  });

  it("renders scheduled previews as text, never markup", () => {
    open();
    builder.handleScheduledList(lists[0] ?? "", [
      { id: "ss-9", fireAt: "2030-06-01T12:00:00.000Z", preview: "<img src=x onerror=alert(1)>" },
    ]);
    const item = query(".scheduled-item");
    expect(item.querySelector("img")).toBeNull();
    expect(item.querySelector(".scheduled-preview")?.textContent).toBe("<img src=x onerror=alert(1)>");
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
    expect(builder.handleError("host is gone", cancels[0]?.req ?? "")).toBe(true);
    expect(query("#builder-error").textContent).toBe("host is gone");
    expect(root.querySelectorAll(".scheduled-item")).toHaveLength(1);
  });

  it("says so when scheduling without a connection", () => {
    connected = false;
    open();
    expect(query("#builder-error").textContent).toBe("Not connected");
    setText("words");
    openChoice();
    openScheduleRow();
    confirmSchedule(localInputValue(new Date(Date.now() + 60 * 60 * 1000)));
    expect(schedules).toHaveLength(1);
    expect(query("#builder-error").textContent).toBe("Not connected");
  });

  it("updates the schedule label when the date changes", () => {
    open();
    openChoice();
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
    setText("words");
    openChoice();
    openScheduleRow();
    const value = localInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
    query<HTMLInputElement>("#builder-schedule-at").value = value;
    query("#builder-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(schedules).toHaveLength(1);
    expect(sends).toHaveLength(0);
    expect(schedules[0]?.fireAt).toBe(new Date(value).toISOString());
  });

  it("submits Send now from the keyboard while choosing", () => {
    open();
    setText("words");
    openChoice();
    query("#builder-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(sends).toHaveLength(1);
    expect(schedules).toHaveLength(0);
  });

  it("opens the choice from the keyboard without sending", () => {
    open();
    setText("words");
    query("#builder-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(root.querySelector("#builder-choice")).not.toBeNull();
    expect(sends).toHaveLength(0);
    expect(schedules).toHaveLength(0);
  });

  it("shows empty and past times on the date field and sends nothing", () => {
    open();
    openChoice();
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

  it("returns to the composer with the confirmation after scheduling", () => {
    open();
    openChoice();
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
});
