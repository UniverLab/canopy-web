// SPDX-License-Identifier: Apache-2.0
// The signed-out home's story markup and wiring. One live terminal screen
// moves from an old computer at night to a phone in the street, a bus and a
// kitchen, and back to the desk at dawn, while six scenes of text play beside
// it. The clock and the paint live in home-story-player.ts. Ported from the
// approved prototype; no inline script, no network calls.

import "./home-story.css";
import { icon } from "./icons-dom.js";
import {
  HOME_STORY_END_LINES,
  HOME_STORY_PHOTOS,
  HOME_STORY_SCENE_PHOTO,
  HOME_STORY_SCENES,
} from "./home-story-copy.js";
import { type StoryParts, createPlayer } from "./home-story-player.js";

const PRIVACY_NOTE = `Signing in shares your GitHub username and numeric id with this relay, kept in a 30-day session cookie. Your sessions travel encrypted between your browser and your machine. <a href="https://univerlab.org/privacy/">Privacy</a>`;
const GRAPH_NODES: readonly (readonly [string, number])[] = [
  ["write", 40],
  ["build", 124],
  ["review", 222],
  ["ship", 320],
];
const FILES: readonly (readonly [string, string])[] = [
  ["load-report.pdf", "just now"],
  ["demo.mp4", "0:42"],
  ["dashboard.png", "1440 x 900"],
];

function renderBeats(): string {
  return HOME_STORY_SCENES.map((scene, index) => {
    const tag = index === 0 ? "h1" : "h2";
    return `<div class="home-story-beat" data-story-beat><${tag}>${scene.title}</${tag}><p>${scene.body}</p></div>`;
  }).join("");
}

function renderPhotos(): string {
  return HOME_STORY_PHOTOS.map(
    (name, index) =>
      `<div class="home-story-photo"><img src="/home/story/${name}.webp" alt="" width="832" height="1472" decoding="async"${index === 0 ? ' fetchpriority="high"' : ' loading="lazy"'}></div>`,
  ).join("");
}

function renderGraph(): string {
  const marks = GRAPH_NODES.map(
    ([name, y]) =>
      `<g><circle cx="104" cy="${y}" r="14" fill="#021513" stroke="#3fb8b0" stroke-width="1.8"/><path d="M98 ${y}l5 5 8-10" stroke="#012624" stroke-width="2.4" opacity="0"/><text x="130" y="${y + 4}">${name}</text></g>`,
  ).join("");
  return `<svg viewBox="0 0 220 380" preserveAspectRatio="xMidYMin meet" fill="none">
            <g stroke="#1f5f5b" stroke-width="1.6"><path d="M104 54V110"/><path d="M104 138V208"/><path d="M104 236V306"/></g>
            <path data-story-back d="M90 222 C22 214 22 132 90 124" stroke="#ffb454" stroke-width="1.6" stroke-dasharray="4 5"/>
            <g data-story-nodes>${marks}</g>
            <circle data-story-pulse r="5" fill="#fde9ff"/>
          </svg>`;
}

function renderScreen(): string {
  const files = FILES.map(
    ([name, meta]) => `<div class="home-story-file"><span>${name}<small>${meta}</small></span></div>`,
  ).join("");
  return `
    <div class="home-story-device" data-story-device aria-hidden="true">
      <div class="home-story-rail" data-story-rail>
        <div class="home-story-pane home-story-term" data-story-term></div>
        <div class="home-story-pane">
          <p class="home-story-pt">invoice-api</p>
          ${renderGraph()}
        </div>
        <div class="home-story-pane">
          <p class="home-story-pt">Files</p>
          ${files}
          <div class="home-story-sheet" data-story-sheet>
            <b>Load report</b>
            <div class="home-story-bar-row"><u style="width:62%"></u>before</div>
            <div class="home-story-bar-row"><u style="width:21%"></u>after</div>
            Three times faster with the new index.
          </div>
        </div>
        <div class="home-story-pane home-story-home">
          <b>While you were out</b>
          <div>load test<i>done</i></div>
          <div>new index<i>done</i></div>
          <div>load report<i>ready</i></div>
          <div>review<i>passed</i></div>
        </div>
      </div>
      <div class="home-story-glass" data-story-glass></div>
      <div class="home-story-shine" data-story-shine></div>
    </div>
    <div class="home-story-touch" data-story-touch aria-hidden="true"></div>`;
}

/** Build the signed-out home's story and the end section below it. */
export function renderHomeStoryHtml(expired: boolean): string {
  const notice = expired ? `<p class="session-expired">Your session expired. Sign in again to continue.</p>` : "";
  const segments = HOME_STORY_SCENES.map((scene, index) => {
    const photo = HOME_STORY_PHOTOS[HOME_STORY_SCENE_PHOTO[index] ?? 0] ?? HOME_STORY_PHOTOS[0];
    return `<button type="button" class="home-story-segment" data-story-segment="${index}" aria-label="${scene.title}"><i></i><img class="home-story-still" src="/home/story/${photo}.webp" alt="" width="832" height="1472" loading="lazy" decoding="async"></button>`;
  }).join("");
  const endItems = HOME_STORY_END_LINES.map(([title, body]) => `<li><strong>${title}</strong>${body}</li>`).join("");
  const github = icon("github");
  return `
    <main class="signin home-story-page">
      <section class="home-story" aria-label="How Canopy remote works">
        <div class="home-story-stage" data-story-stage>
          <div class="home-story-world" aria-hidden="true">${renderPhotos()}</div>
          <div class="home-story-veil" aria-hidden="true"></div>
          <div class="home-story-beats">${renderBeats()}</div>
          ${renderScreen()}
          <div class="home-story-night" data-story-night aria-hidden="true"></div>
          <div class="home-story-foot" aria-hidden="true"></div>
        </div>
        <div class="home-story-controls">
          ${notice}
          <button type="button" class="home-story-cta signin-github" id="signin-go" data-signin-go>${github}Sign in with GitHub</button>
          <div class="home-story-bar" role="group" aria-label="Story">
            <button type="button" class="home-story-play" data-story-play aria-label="Pause"></button>
            <div class="home-story-segments">${segments}</div>
          </div>
        </div>
      </section>
      <section class="home-story-end" aria-label="Nothing to open">
        <div class="home-story-end-inner">
          <h2>Nothing to open on your network.</h2>
          <ol>${endItems}</ol>
          <button type="button" class="home-story-cta signin-github" data-signin-go>${github}Sign in with GitHub</button>
          <p class="home-privacy">${PRIVACY_NOTE}</p>
        </div>
      </section>
    </main>`;
}

function queryParts(root: HTMLElement): StoryParts | null {
  const stage = root.querySelector<HTMLElement>("[data-story-stage]");
  const device = root.querySelector<HTMLElement>("[data-story-device]");
  const rail = root.querySelector<HTMLElement>("[data-story-rail]");
  const term = root.querySelector<HTMLElement>("[data-story-term]");
  const nodes = root.querySelector<HTMLElement>("[data-story-nodes]");
  const pulse = root.querySelector<SVGCircleElement>("[data-story-pulse]");
  const back = root.querySelector<SVGPathElement>("[data-story-back]");
  const sheet = root.querySelector<HTMLElement>("[data-story-sheet]");
  const touch = root.querySelector<HTMLElement>("[data-story-touch]");
  const night = root.querySelector<HTMLElement>("[data-story-night]");
  const glass = root.querySelector<HTMLElement>("[data-story-glass]");
  const shine = root.querySelector<HTMLElement>("[data-story-shine]");
  const play = root.querySelector<HTMLButtonElement>("[data-story-play]");
  const all = [stage, device, rail, term, nodes, pulse, back, sheet, touch, night, glass, shine, play];
  if (all.some((part) => part === null || part === undefined)) return null;
  return {
    stage: stage as HTMLElement,
    photos: [...root.querySelectorAll<HTMLElement>(".home-story-photo")],
    beats: [...root.querySelectorAll<HTMLElement>("[data-story-beat]")],
    device: device as HTMLElement,
    rail: rail as HTMLElement,
    term: term as HTMLElement,
    nodes: nodes as HTMLElement,
    pulse: pulse as SVGCircleElement,
    back: back as SVGPathElement,
    sheet: sheet as HTMLElement,
    touch: touch as HTMLElement,
    night: night as HTMLElement,
    glass: glass as HTMLElement,
    shine: shine as HTMLElement,
    segments: [...root.querySelectorAll<HTMLElement>("[data-story-segment]")],
    play: play as HTMLButtonElement,
  };
}

/**
 * The first screen is the header plus the story: hand the story the header's
 * height to leave free. Measured, because the banner and the safe area set it.
 * The header stays outside `main`, so it is still the page's banner.
 */
function fitStoryUnderHeader(root: HTMLElement): void {
  const header = root.querySelector<HTMLElement>(".topbar");
  const page = root.querySelector<HTMLElement>(".home-story-page");
  if (header === null || page === null) return;
  const fit = (): void => page.style.setProperty("--home-header-h", `${header.offsetHeight}px`);
  fit();
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(header);
}

/** Attach the story's clock and controls, and both sign-in buttons. */
export function wireHomeStory(root: HTMLElement, onSignIn: () => void): void {
  for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-signin-go]")) {
    btn.addEventListener("click", onSignIn);
  }
  // Before the player: it sizes the scenes from the stage's height.
  fitStoryUnderHeader(root);
  const parts = queryParts(root);
  if (parts === null) return;
  createPlayer(parts).start();
}
