// SPDX-License-Identifier: Apache-2.0
// Every line the signed-out home's story shows, in one place. The texts are
// the approved prototype's, verbatim; English, like the rest of the app.

export interface HomeStoryScene {
  title: string;
  body: string;
}

export const HOME_STORY_SCENES: readonly HomeStoryScene[] = [
  { title: "Leave the desk.", body: "Your agents keep working on your computer." },
  { title: "The screen comes with you.", body: "Same session, wherever you are." },
  { title: "An agent needs you.", body: "Answer with one tap." },
  { title: "See the whole job.", body: "What is running, and what was sent back." },
  { title: "The result finds you.", body: "Reports, images and videos." },
  { title: "Come back. It is all there.", body: "Nothing to sync, nothing to send." },
];

/** The five photographs, in story order; the first one loads with priority. */
export const HOME_STORY_PHOTOS: readonly string[] = ["desk-night", "street", "bus", "kitchen", "desk-dawn"];

/** The three facts below the story: [title, body]. HTML, from the prototype. */
export const HOME_STORY_END_LINES: readonly (readonly [string, string])[] = [
  ["Your computer calls out, never in.", "There is no port to open and no address to share."],
  ["Only the two ends can read it.", "Terminal, files and graphs travel encrypted between the browser and your computer."],
  [
    "Three steps, once.",
    "Install Canopy, run <code>canopy remote login</code> on the computer, then sign in here with the same GitHub account.",
  ],
];

/** One row of the terminal: its colour class and its text. `ask` is the card. */
export type HomeStoryTermRow = readonly [string, string];

export const HOME_STORY_TERM: readonly HomeStoryTermRow[] = [
  ["c", "> read the invoice service"],
  ["d", "31 files, 4 endpoints"],
  ["", "the list has no page limit"],
  ["", "added a limit of 50"],
  ["g", "✓ 38 tests passed"],
  ["d", " "],
  ["c", "> now test it under load"],
  ["d", "reading the spec"],
  ["", "writing src/index.ts"],
  ["", "writing load.test.ts"],
  ["g", "✓ 42 tests passed"],
  ["d", "measuring the database"],
  ["", "12 000 rows in 480 ms"],
  ["", "an index would fix it"],
  ["a", "? waiting for you"],
  ["ask", ""],
  ["c", "approved from your phone"],
  ["", "creating the index"],
  ["", "12 000 rows in 160 ms"],
  ["g", "✓ done, report coming"],
];

/** The approval card that appears in the terminal, as static markup. */
export const HOME_STORY_ASK_HTML =
  '<b>Create the index now?</b>It locks the table for two seconds.<span><i>Approve</i><i>Not yet</i></span>';

/**
 * The photograph each scene sits on, by scene index. The scene bar shows it as
 * the still image of that scene when the page asks for reduced motion.
 */
export const HOME_STORY_SCENE_PHOTO: readonly number[] = [0, 1, 1, 2, 3, 4];
