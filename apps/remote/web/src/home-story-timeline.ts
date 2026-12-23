// SPDX-License-Identifier: Apache-2.0
// The signed-out home's clock and camera, as pure functions so the motion
// can be tested without a browser. The story runs on seconds from 0 to
// STORY_END; progressAt maps those seconds to a progress value in [0, 1]
// that the scene layout reads. Ported from the approved prototype.

export const STORY_END = 33.6;
/** Where each scene starts, in seconds; the bar's segments follow these. */
export const SCENE_STARTS: readonly number[] = [0, 3.6, 8.2, 14.6, 20.4, 25.8];
/** Where a segment seeks to while the story is paused. */
export const SCENE_SEEKS: readonly number[] = [2.5, 7.4, 10.6, 18, 24.6, 30];

/** [x, y, width, height] of a device's glass inside its 832 x 1472 photo. */
export type Box = readonly [number, number, number, number];
/** Offset and scale that place a photo on the stage: [x, y, scale]. */
export type Camera = readonly [number, number, number];

export const OLD_SCREEN: Box = [143, 594, 546, 404];
export const PHONE_SCREEN: Box = [231, 400, 382, 789];

/** The layout the camera frames the photos against. */
export interface StageView {
  wide: boolean;
  low: boolean;
  width: number;
  height: number;
}

const PROGRESS_KEYS: readonly (readonly [number, number])[] = [
  [0, 0], [3.6, 0.075], [6.6, 0.25], [8.2, 0.3], [10.8, 0.378], [12.6, 0.43],
  [14.6, 0.5], [16, 0.575], [20.4, 0.69], [21.8, 0.765], [23.6, 0.83],
  [25.8, 0.86], [28.2, 0.955], [32.4, 1],
];

export function clamp(x: number, low = 0, high = 1): number {
  return Math.min(high, Math.max(low, x));
}

/** Smoothstep: 0 before a, 1 after b, eased in between. */
export function smooth(p: number, a: number, b: number): number {
  const t = clamp((p - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Progress of the story at a clock reading in seconds. */
export function progressAt(seconds: number): number {
  for (let i = 1; i < PROGRESS_KEYS.length; i++) {
    const prev = PROGRESS_KEYS[i - 1];
    const next = PROGRESS_KEYS[i];
    if (prev === undefined || next === undefined) break;
    if (seconds <= next[0]) {
      return prev[1] + ((next[1] - prev[1]) * (seconds - prev[0])) / (next[0] - prev[0]);
    }
  }
  return 1;
}

/** The scene index a clock reading falls in. */
export function sceneAt(seconds: number): number {
  return SCENE_STARTS.filter((start) => start <= seconds).length - 1;
}

/** The largest breath zoom of the photos; the fit leaves room for it. */
const MAX_BREATH = 1.06;
/** Room kept under the phone for the foot fade. */
const PHONE_BOTTOM_ROOM = 16;
/** The glass height a stage too short for the fit (landscape) still gets. */
const MIN_PHONE_HEIGHT = 160;
/** The width in CSS pixels the phone's screen content is laid out at. */
const SCREEN_DESIGN_WIDTH = 170;

/**
 * The unzoomed scale at which the phone's glass fills the stage's height,
 * below the header band and above the bottom room, at the largest breath.
 */
export function unitScale(view: StageView): number {
  const room = Math.max(MIN_PHONE_HEIGHT, view.height - stageTop(view) - PHONE_BOTTOM_ROOM);
  return room / (PHONE_SCREEN[3] * MAX_BREATH);
}

/**
 * How much the screen's content is scaled on a photo drawn at a camera scale,
 * so the text keeps its proportion to the glass at every stage size.
 */
export function screenZoom(cameraScale: number): number {
  return (cameraScale * PHONE_SCREEN[2]) / SCREEN_DESIGN_WIDTH;
}

/** Where the phone's glass top sits on the stage, below the header band. */
function stageTop(view: StageView): number {
  return view.low ? 150 : 200;
}

/**
 * Frame the photos: the stage's camera for a photo, breathing with zoom. The
 * photo, the phone and its screen scale as one group to the stage's height;
 * the width only centres it, so narrow stages show the photo's sides fading.
 */
export function camera(view: StageView, phone: boolean, zoom: number): Camera {
  if (view.wide) {
    const scale = (view.height / (phone ? 1180 : 1250)) * zoom;
    return [view.width * 0.71 - 416 * scale, view.height * 0.5 - (phone ? 800 : 850) * scale, scale];
  }
  const scale = unitScale(view) * zoom;
  const x = view.width / 2 - (phone ? 421 : 416) * scale;
  const y = stageTop(view) - 400 * scale;
  return [x, y, scale];
}

/** Map a glass box in photo pixels onto the stage through a camera. */
export function placeBox(cam: Camera, box: Box): Box {
  return [cam[0] + box[0] * cam[2], cam[1] + box[1] * cam[2], box[2] * cam[2], box[3] * cam[2]];
}
