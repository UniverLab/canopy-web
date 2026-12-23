// SPDX-License-Identifier: Apache-2.0
// The signed-out home's story: six scenes in the prototype's order and words,
// both sign-in buttons, the one-time expiry notice, reduced motion, seeking by
// segment and arrow key, and no script tag or prototype leftovers.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { armSessionExpiredNotice } from "../src/auth.js";
import { type EntryViewHooks, renderSignIn } from "../src/entry-views.js";
import { HOME_STORY_SCENES } from "../src/home-story-copy.js";
import { renderHomeStoryHtml, wireHomeStory } from "../src/home-story.js";
import { PHONE_SCREEN, camera, placeBox, screenZoom } from "../src/home-story-timeline.js";

function entryHooks(): EntryViewHooks {
  return {
    header: () => `<header class="topbar"><div class="topbar-inner"></div></header>`,
    online: () => [],
    paired: () => [],
    draft: () => ({ code: "", hostId: "", label: "" }),
    snapshotDraft: () => {},
    pairError: () => null,
    pairBusy: () => false,
    setPairError: () => {},
    onPair: () => {},
    onConnect: () => {},
    onPairAgain: () => {},
  };
}

function stubMatchMedia(reduced: boolean): void {
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
}

describe("the signed-out home story", () => {
  let root: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let wsSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    localStorage.clear();
    fetchSpy = vi.fn(() => {
      throw new Error("the story must not call fetch");
    });
    wsSpy = vi.fn(() => {
      throw new Error("the story must not open a WebSocket");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("WebSocket", wsSpy);
    stubMatchMedia(false);
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    root.remove();
    document.body.innerHTML = "";
    sessionStorage.clear();
    localStorage.clear();
  });

  it("shows the six scenes in the prototype's order and words", () => {
    root.innerHTML = renderHomeStoryHtml(false);
    const beats = [...root.querySelectorAll("[data-story-beat]")];
    expect(beats).toHaveLength(6);
    expect(HOME_STORY_SCENES.map((scene) => scene.title)).toEqual([
      "Leave the desk.",
      "The screen comes with you.",
      "An agent needs you.",
      "See the whole job.",
      "The result finds you.",
      "Come back. It is all there.",
    ]);
    beats.forEach((beat, index) => {
      expect(beat.querySelector("h1, h2")?.textContent).toBe(HOME_STORY_SCENES[index]?.title);
      expect(beat.querySelector("p")?.textContent).toBe(HOME_STORY_SCENES[index]?.body);
    });
  });

  it("carries the three facts and no prototype leftovers or script", () => {
    root.innerHTML = renderHomeStoryHtml(false);
    expect(root.querySelector(".home-story-end h2")?.textContent).toBe("Nothing to open on your network.");
    expect(root.querySelectorAll(".home-story-end li")).toHaveLength(3);
    expect(root.textContent).not.toContain("Prototype:");
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelectorAll("[data-story-segment]")).toHaveLength(6);
  });

  it("starts the sign-in through both buttons", () => {
    root.innerHTML = renderHomeStoryHtml(false);
    const onSignIn = vi.fn();
    wireHomeStory(root, onSignIn);
    const buttons = root.querySelectorAll<HTMLButtonElement>("[data-signin-go]");
    expect(buttons).toHaveLength(2);
    buttons.forEach((button) => button.click());
    expect(onSignIn).toHaveBeenCalledTimes(2);
  });

  it("shows the one-time session-expired notice directly before #signin-go", () => {
    armSessionExpiredNotice();
    renderSignIn(root, entryHooks());
    const notice = root.querySelector(".session-expired");
    expect(notice?.textContent).toBe("Your session expired. Sign in again to continue.");
    expect(notice?.nextElementSibling).toBe(root.querySelector("#signin-go"));
  });

  it("starts paused on the first scene under reduced motion", () => {
    stubMatchMedia(true);
    root.innerHTML = renderHomeStoryHtml(false);
    wireHomeStory(root, () => {});
    expect(root.querySelector("[data-story-play]")?.getAttribute("aria-label")).toBe("Play");
    expect(beatOpacity(0)).toBe("1");
    expect(beatOpacity(2)).toBe("0");
  });

  it("changes scene when a segment is tapped and when the right arrow is pressed", () => {
    stubMatchMedia(true);
    root.innerHTML = renderHomeStoryHtml(false);
    wireHomeStory(root, () => {});
    root.querySelector<HTMLButtonElement>('[data-story-segment="2"]')?.click();
    expect(beatOpacity(2)).toBe("1");
    expect(beatOpacity(0)).toBe("0");
    globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(beatOpacity(3)).toBe("1");
  });

  it("steps one scene on a horizontal swipe over the story, and ignores a vertical one", () => {
    stubMatchMedia(true);
    root.innerHTML = renderHomeStoryHtml(false);
    wireHomeStory(root, () => {});
    const stage = root.querySelector<HTMLElement>("[data-story-stage]");
    swipe(stage, 200, 100, 120, 104);
    expect(beatOpacity(1)).toBe("1");
    swipe(stage, 100, 100, 104, 300);
    expect(beatOpacity(1)).toBe("1");
  });

  it("ignores a swipe that starts on a segment button", () => {
    stubMatchMedia(true);
    root.innerHTML = renderHomeStoryHtml(false);
    wireHomeStory(root, () => {});
    swipe(root.querySelector<HTMLElement>('[data-story-segment="0"]'), 200, 100, 120, 100);
    expect(beatOpacity(1)).toBe("0");
  });

  it("steps back one scene on the left arrow key", () => {
    stubMatchMedia(true);
    root.innerHTML = renderHomeStoryHtml(false);
    wireHomeStory(root, () => {});
    root.querySelector<HTMLButtonElement>('[data-story-segment="2"]')?.click();
    globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(beatOpacity(1)).toBe("1");
  });

  it("labels the play button Pause while the story runs and Play once paused", () => {
    root.innerHTML = renderHomeStoryHtml(false);
    wireHomeStory(root, () => {});
    const play = root.querySelector<HTMLButtonElement>("[data-story-play]");
    expect(play?.getAttribute("aria-label")).toBe("Pause");
    play?.click();
    expect(play?.getAttribute("aria-label")).toBe("Play");
  });

  function swipe(target: Element | null, fromX: number, fromY: number, toX: number, toY: number): void {
    target?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: fromX, clientY: fromY }));
    target?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: toX, clientY: toY }));
  }

  function beatOpacity(index: number): string | undefined {
    return root.querySelectorAll<HTMLElement>("[data-story-beat]")[index]?.style.opacity;
  }

  it("leaves the header's height free in the first screen", () => {
    root.innerHTML = `<header class="topbar"></header>${renderHomeStoryHtml(false)}`;
    const header = root.querySelector<HTMLElement>(".topbar");
    Object.defineProperty(header, "offsetHeight", { value: 64 });
    wireHomeStory(root, () => {});
    const page = root.querySelector<HTMLElement>(".home-story-page");
    expect(page?.style.getPropertyValue("--home-header-h")).toBe("64px");
  });
});

describe("the story's camera", () => {
  const narrow = (width: number, height: number) => ({ wide: false, low: height < 766, width, height });

  it("sizes the phone by the stage's height alone and keeps it whole", () => {
    for (const height of [400, 560, 800]) {
      const cam = camera(narrow(360, height), true, 1.06);
      const [, y, , h] = placeBox(cam, PHONE_SCREEN);
      expect(y + h).toBeLessThanOrEqual(height);
      expect(camera(narrow(430, height), true, 1.06)[2]).toBe(cam[2]);
    }
  });

  it("scales the screen's content with the glass", () => {
    const ratio = (height: number): number => {
      const cam = camera(narrow(390, height), true, 1.03);
      return placeBox(cam, PHONE_SCREEN)[2] / screenZoom(cam[2]);
    };
    expect(ratio(400)).toBeCloseTo(170);
    expect(ratio(800)).toBeCloseTo(170);
  });

  it("never turns the photo inside out on a stage too short for the fit", () => {
    expect(camera(narrow(844, 150), true, 1)[2]).toBeGreaterThan(0);
  });
});
