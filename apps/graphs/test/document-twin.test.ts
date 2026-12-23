// SPDX-License-Identifier: Apache-2.0
/**
 * `mdText`, the escaper every markdown twin line goes through: author text can
 * never open or close a link, whatever backslashes, brackets and parentheses it
 * carries, and text without special characters reads back as its author wrote it.
 */
import { describe, expect, it } from "vitest";
import { mdText } from "../src/pages/document.js";

/**
 * Count the brackets a markdown reader would treat as live: a `[` or `]` not
 * preceded by an escaping backslash. A backslash escapes the character after it,
 * so `\\]` is a literal backslash followed by a live bracket.
 */
function liveBrackets(markdown: string): number {
  let live = 0;
  for (let i = 0; i < markdown.length; i += 1) {
    const ch = markdown[i];
    if (ch === "\\") {
      i += 1;
    } else if (ch === "[" || ch === "]") {
      live += 1;
    }
  }
  return live;
}

/** Undo the escapes: every backslash in the output escapes the character after it. */
function unescape(markdown: string): string {
  return markdown.replace(/\\(.)/g, "$1");
}

/** The twin line the page writes around an author's text, as the list entries do. */
function twinLine(name: string, text: string): string {
  return `- ${name}: ${mdText(text)}`;
}

const ASCII_PUNCTUATION = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

/** Length of the escape starting at `i` (a backslash before ASCII punctuation), or 0. */
function escapeLength(markdown: string, i: number): number {
  const escaped = markdown.charAt(i + 1);
  return markdown.charAt(i) === "\\" && escaped !== "" && ASCII_PUNCTUATION.includes(escaped) ? 2 : 0;
}

/** Index of the `)` that closes a link destination starting at `start`, or -1. */
function destinationEnd(markdown: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < markdown.length) {
    const step = escapeLength(markdown, i);
    const ch = markdown.charAt(i);
    if (step > 0) {
      i += step;
    } else if (ch === ")" && depth === 0) {
      return i;
    } else {
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
      }
      i += 1;
    }
  }
  return -1;
}

/**
 * How many inline links a CommonMark reader makes out of `markdown`: a backslash
 * before punctuation is literal, an unescaped `[` opens a label, and an unescaped
 * `](` with a later `)` closes a link. Bare URLs are not links.
 */
function linkCount(markdown: string): number {
  let links = 0;
  let open = 0;
  let i = 0;
  while (i < markdown.length) {
    const step = escapeLength(markdown, i);
    const ch = markdown.charAt(i);
    if (step > 0) {
      i += step;
    } else if (ch === "[") {
      open += 1;
      i += 1;
    } else if (ch === "]") {
      const end = open > 0 && markdown.charAt(i + 1) === "(" ? destinationEnd(markdown, i + 2) : -1;
      if (open > 0) {
        open -= 1;
      }
      if (end >= 0) {
        links += 1;
        i = end + 1;
      } else {
        i += 1;
      }
    } else {
      i += 1;
    }
  }
  return links;
}

describe("mdText", () => {
  it("positive control: the link counter sees a real link and not an escaped one", () => {
    expect(linkCount("[a](/b)")).toBe(1);
    expect(linkCount("\\[a\\](/b)")).toBe(0);
  });

  it("escapes a closing bracket that follows an author backslash", () => {
    const out = mdText("a\\]b");
    expect(out).toBe("a\\\\\\]b");
    expect(liveBrackets(out)).toBe(0);
  });

  it("escapes a double backslash before a bracket", () => {
    const out = mdText("a\\\\]b");
    expect(liveBrackets(out)).toBe(0);
    expect(unescape(out)).toBe("a\\\\]b");
  });

  it("escapes an opening bracket", () => {
    const out = mdText("\\[x");
    expect(out).toBe("\\\\\\[x");
    expect(liveBrackets(out)).toBe(0);
  });

  it("keeps long runs of backslashes before a bracket from pairing with it", () => {
    for (let n = 1; n <= 9; n += 1) {
      const author = `${"\\".repeat(n)}]`;
      const out = mdText(author);
      expect(liveBrackets(out)).toBe(0);
      expect(unescape(out)).toBe(author);
    }
  });

  it("makes no link from a run of backslashes before a planted link", () => {
    for (let n = 1; n <= 9; n += 1) {
      const slashes = "\\".repeat(n);
      for (const author of [`${slashes}](https://example.com)`, `${slashes}[evil](https://example.com)`]) {
        const line = twinLine("Name", author);
        expect(liveBrackets(line)).toBe(0);
        expect(linkCount(line)).toBe(0);
      }
    }
  });

  it("neutralizes an author's planted link in a document twin", () => {
    const planted = "x\\](javascript:alert(1)) [evil](https://example.com)";
    const line = twinLine("Name", planted);
    expect(liveBrackets(line)).toBe(0);
    expect(unescape(line)).toBe(`- Name: ${planted}`);
    expect(linkCount(line)).toBe(0);
  });

  it("neutralizes an author's planted link in a pattern twin", () => {
    const planted = "Pattern\\]\\(/evil\\) [steal](/x)";
    const line = `[${mdText(planted)}](/patterns/real-slug)`;
    expect(line.endsWith("](/patterns/real-slug)")).toBe(true);
    expect(linkCount(line)).toBe(1);
  });

  it("neutralizes an author's planted link in a row twin", () => {
    const planted = "row\\\\] [owned](https://example.com)";
    const line = twinLine("Reason", planted);
    expect(liveBrackets(line)).toBe(0);
    expect(unescape(line)).toBe(`- Reason: ${planted}`);
    expect(linkCount(line)).toBe(0);
  });

  it("does not autolink a bare URL in author text", () => {
    const line = twinLine("Note", "see https://example.com for details");
    expect(linkCount(line)).toBe(0);
  });

  it("leaves text without special characters as its author wrote it", () => {
    const plain = "plain words, numbers 42 and (parentheses) with * stars";
    expect(mdText(plain)).toBe(plain);
  });

  it("reads a literal backslash as the author wrote it", () => {
    const author = "C:\\temp\\file";
    expect(unescape(mdText(author))).toBe(author);
  });

  it("flattens line breaks to spaces before escaping", () => {
    expect(mdText("one\r\ntwo\nthree\rfour")).toBe("one two three four");
  });
});
