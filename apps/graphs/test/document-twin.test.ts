// SPDX-License-Identifier: Apache-2.0
/**
 * `mdText`, the escaper every markdown twin line goes through. Each twin shape is
 * read by the reference CommonMark parser: author text makes no link, image, code
 * span or raw HTML; every link the page writes keeps its own destination; and the
 * parsed text is the author's text, with line breaks flattened to spaces.
 */
import * as commonmark from "commonmark";
import { describe, expect, it } from "vitest";
import { mdText } from "../src/pages/document.js";

const PAGE_LINK = "/patterns/real";

/** One twin line shape: how the page writes the author text, and what it should read back as. */
interface Shape {
  readonly name: string;
  readonly line: (text: string) => string;
  /** Plain text the page writes before the author text. */
  readonly prefix: string;
  /** Destinations of the links the page itself writes on this line. */
  readonly pageLinks: readonly string[];
}

const SHAPES: readonly Shape[] = [
  { name: "list entry", line: (text) => `- N: ${mdText(text)}`, prefix: "N: ", pageLinks: [] },
  {
    name: "pattern entry",
    line: (text) => `- [${mdText(text)}](${PAGE_LINK})`,
    prefix: "",
    pageLinks: [PAGE_LINK],
  },
  { name: "heading", line: (text) => `### ${mdText(text)}`, prefix: "", pageLinks: [] },
  { name: "indented line", line: (text) => `- x\n  ${mdText(text)}`, prefix: "x ", pageLinks: [] },
];

/** Author texts that each name one item of the objective, plus neighbours of it. */
const FIXED_CASES: readonly string[] = [
  "<https://e.co>",
  '<a href="x">',
  "<!a",
  "[\\`](/patterns/real) — \\`",
  "\\](javascript:x)",
  "![a](b)",
  "&amp;",
  "&#35; and &x;",
  "*a*",
  "_a_",
  "`code`",
  "# h",
  "1. x",
  "1) x",
  "- x",
  "> q",
  "=",
  "title #",
  "[evil](https://example.com)",
  "a\\",
  "C:\\temp\\file",
];

/** Characters a generated author text is built from. */
const SPECIAL = ["\\", "[", "]", "`", "<", ">", "!", "&", "*", "_", "#", "(", ")", "1", "."];

const parser = new commonmark.Parser();

/** What the reference parser made of one line: its links, anything foreign, and its text. */
interface Parsed {
  readonly links: string[];
  readonly foreign: string[];
  readonly text: string;
}

/** Node types that only author text can produce on a twin line; any of them is foreign. */
const FOREIGN_TYPES = new Set(["image", "html_inline", "html_block", "code", "code_block", "thematic_break"]);

/** Read a parsed twin line: its links, its foreign nodes, and the text a reader sees. */
function parse(markdown: string): Parsed {
  const walker = parser.parse(markdown).walker();
  const links: string[] = [];
  const foreign: string[] = [];
  let text = "";
  for (let event = walker.next(); event; event = walker.next()) {
    const { node, entering } = event;
    if (!entering) {
      continue;
    }
    if (node.type === "link") {
      links.push(node.destination ?? "");
    } else if (FOREIGN_TYPES.has(node.type)) {
      foreign.push(`${node.type}: ${node.literal ?? ""}`);
    }
    if (node.type === "text" || node.type === "code") {
      text += node.literal ?? "";
    } else if (node.type === "softbreak") {
      text += " ";
    }
  }
  return { links, foreign, text };
}

/** The author's text as the page reads it back: line breaks become spaces. */
function flatten(text: string): string {
  return text.replace(/\r\n|\r|\n/g, " ");
}

/** Assert one author text, placed on one twin shape, reads back cleanly. */
function expectClean(shape: Shape, author: string): void {
  const markdown = shape.line(author);
  const parsed = parse(markdown);
  expect(parsed.foreign, `${shape.name}: ${markdown}`).toEqual([]);
  expect(parsed.links, `${shape.name}: ${markdown}`).toEqual(shape.pageLinks);
  expect(parsed.text, `${shape.name}: ${markdown}`).toBe(`${shape.prefix}${flatten(author)}`);
}

/** Every string of length 1 to `maxLength` over `alphabet`, in a fixed order. */
function exhaustive(alphabet: readonly string[], maxLength: number): string[] {
  let strings: string[] = [""];
  const out: string[] = [];
  for (let length = 1; length <= maxLength; length += 1) {
    strings = strings.flatMap((prefix) => alphabet.map((ch) => prefix + ch));
    out.push(...strings);
  }
  return out;
}

/** A seeded generator in [0, 1): the same sequence every run. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` seeded strings of length 1 to 8 over the special characters, plus `a` and space. */
function seededStrings(count: number, seed: number): string[] {
  const random = mulberry32(seed);
  const alphabet = [...SPECIAL, "a", " "];
  const out: string[] = [];
  while (out.length < count) {
    const length = 1 + Math.floor(random() * 8);
    let text = "";
    for (let i = 0; i < length; i += 1) {
      text += alphabet[Math.floor(random() * alphabet.length)];
    }
    if (text.trim() === text) {
      out.push(text);
    }
  }
  return out;
}

describe("mdText, read by the CommonMark parser", () => {
  it("positive control: the parser sees a real link, and none once escaped", () => {
    expect(parse("- [a](/b)").links).toEqual(["/b"]);
    expect(parse("- \\[a\\](/b)").links).toEqual([]);
  });

  it("makes no link, image, code or raw HTML from the fixed cases, and reads them back", () => {
    for (const author of FIXED_CASES) {
      for (const shape of SHAPES) {
        expectClean(shape, author);
      }
    }
  });

  it("holds for every text of up to three special characters", () => {
    for (const author of exhaustive(SPECIAL, 3)) {
      for (const shape of SHAPES) {
        expectClean(shape, author);
      }
    }
  });

  it("holds for 200 seeded texts of up to eight characters", () => {
    for (const author of seededStrings(200, 0x5eed)) {
      for (const shape of SHAPES) {
        expectClean(shape, author);
      }
    }
  });

  it("escapes a closing bracket that follows an author backslash", () => {
    expect(mdText("a\\]b")).toBe("a\\\\\\]b");
  });

  it("escapes an opening bracket", () => {
    expect(mdText("\\[x")).toBe("\\\\\\[x");
  });

  it("escapes the emphasis and code markers an author writes", () => {
    expect(mdText("*a* _b_ `c`")).toBe("\\*a\\* \\_b\\_ \\`c\\`");
  });

  it("escapes an ampersand only where it would open an entity", () => {
    expect(mdText("&amp; & a&b")).toBe("\\&amp; & a&b");
  });

  it("escapes a leading block marker and an ordered-list number", () => {
    expect(mdText("# h")).toBe("\\# h");
    expect(mdText("1. x")).toBe("1\\. x");
    expect(mdText("1) x")).toBe("1\\) x");
    expect(mdText("- x")).toBe("\\- x");
  });

  it("escapes a closing heading hash but not a hash inside a word", () => {
    expect(mdText("title #")).toBe("title \\#");
    expect(mdText("C#")).toBe("C#");
  });

  it("leaves a bare URL in plain text as it is", () => {
    expect(mdText("see https://example.com for details")).toBe("see https://example.com for details");
  });

  it("leaves text without special characters as its author wrote it", () => {
    const plain = "plain words, numbers 42 and (parentheses) with dashes-here";
    expect(mdText(plain)).toBe(plain);
  });

  it("escapes stars in plain text so the reader sees them", () => {
    expect(mdText("plain words, numbers 42 and (parentheses) with * stars")).toBe(
      "plain words, numbers 42 and (parentheses) with \\* stars",
    );
  });

  it("reads a literal backslash as the author wrote it", () => {
    expect(parse(`- N: ${mdText("C:\\temp\\file")}`).text).toBe("N: C:\\temp\\file");
  });

  it("flattens line breaks to spaces before escaping", () => {
    expect(mdText("one\r\ntwo\nthree\rfour")).toBe("one two three four");
  });
});
