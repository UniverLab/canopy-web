// SPDX-License-Identifier: Apache-2.0
// Markdown for the shelf viewer, with no dependency: block structure
// (headings, lists, tables, fenced code, paragraphs) plus inline code,
// links, bold and italic. Everything is built from text nodes and an
// allowlist of elements, so HTML inside the file shows as text and
// never becomes markup. Links open in a new tab with noopener. Wide
// tables and code scroll inside their own box.

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Render markdown text into an element that only holds safe nodes. */
export function renderMarkdown(source: string): HTMLElement {
  const root = document.createElement("div");
  root.className = "viewer-md";
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  let paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length === 0) {
      return;
    }
    const p = document.createElement("p");
    appendInline(p, paragraph.join("\n"));
    root.append(p);
    paragraph = [];
  };
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (/^\s*$/.test(line)) {
      flushParagraph();
      i += 1;
      continue;
    }
    const fence = line.match(/^\s*```\s*(\S*)\s*$/);
    if (fence) {
      flushParagraph();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? "")) {
        body.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      const box = document.createElement("div");
      box.className = "md-scroll";
      const pre = document.createElement("pre");
      pre.textContent = body.join("\n");
      if ((fence[1] ?? "") !== "") {
        pre.dataset.lang = fence[1];
      }
      box.append(pre);
      root.append(box);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading && (heading[2] ?? "") !== "") {
      flushParagraph();
      const level = Math.min(6, heading[1]?.length ?? 1);
      const el = document.createElement(`h${String(level)}`);
      appendInline(el, heading[2] ?? "");
      root.append(el);
      i += 1;
      continue;
    }
    if (isTableRow(line) && isTableDelimiter(lines[i + 1] ?? "")) {
      flushParagraph();
      const headers = splitRow(line);
      i += 2;
      const box = document.createElement("div");
      box.className = "md-scroll";
      const table = document.createElement("table");
      const headRow = document.createElement("tr");
      for (const cell of headers) {
        const th = document.createElement("th");
        appendInline(th, cell);
        headRow.append(th);
      }
      const thead = document.createElement("thead");
      thead.append(headRow);
      const tbody = document.createElement("tbody");
      while (i < lines.length && isTableRow(lines[i] ?? "")) {
        const tr = document.createElement("tr");
        for (const cell of splitRow(lines[i] ?? "")) {
          const td = document.createElement("td");
          appendInline(td, cell);
          tr.append(td);
        }
        tbody.append(tr);
        i += 1;
      }
      table.append(thead, tbody);
      box.append(table);
      root.append(box);
      continue;
    }
    const listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      flushParagraph();
      const { node, next } = readList(lines, i);
      root.append(node);
      i = next;
      continue;
    }
    if (/^\s{4,}\S/.test(line) || /^\t/.test(line)) {
      flushParagraph();
      const body: string[] = [];
      while (
        i < lines.length &&
        (lines[i] !== "" && (/^\s{4,}/.test(lines[i] ?? "") || /^\t/.test(lines[i] ?? "")))
      ) {
        body.push((lines[i] ?? "").replace(/^(\t| {4})/, ""));
        i += 1;
      }
      const box = document.createElement("div");
      box.className = "md-scroll";
      const pre = document.createElement("pre");
      pre.textContent = body.join("\n");
      box.append(pre);
      root.append(box);
      continue;
    }
    paragraph.push(line.trim());
    i += 1;
  }
  flushParagraph();
  return root;
}

function isTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line) && line.includes("|", 1);
}

function isTableDelimiter(line: string): boolean {
  const cells = line.trim().replace(/^\||\|$/g, "").split("|");
  return (
    cells.length > 0 &&
    cells.every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell))
  );
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

interface ListRead {
  node: HTMLElement;
  next: number;
}

function readList(lines: string[], start: number): ListRead {
  const first = lines[start]?.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
  const ordered = first?.[2] !== undefined && /^\d/.test(first[2]);
  const list = document.createElement(ordered ? "ol" : "ul");
  let i = start;
  const baseIndent = (first?.[1] ?? "").replace(/\t/g, "    ").length;
  while (i < lines.length) {
    const match = lines[i]?.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (!match) {
      break;
    }
    const indent = (match[1] ?? "").replace(/\t/g, "    ").length;
    if (indent < baseIndent) {
      break;
    }
    if (indent > baseIndent) {
      const { node, next } = readList(lines, i);
      list.lastElementChild?.append(node);
      i = next;
      continue;
    }
    const itemOrdered = /^\d/.test(match[2] ?? "");
    if (itemOrdered !== ordered) {
      break;
    }
    const li = document.createElement("li");
    appendInline(li, match[3] ?? "");
    list.append(li);
    i += 1;
  }
  return { node: list, next: i };
}

/** Inline code, links, bold and italic onto text nodes and safe elements. */
export function appendInline(parent: HTMLElement, source: string): void {
  for (const part of tokenizeInline(source)) {
    if (part.kind === "text") {
      parent.append(document.createTextNode(part.text));
    } else if (part.kind === "code") {
      const code = document.createElement("code");
      code.textContent = part.text;
      parent.append(code);
    } else if (part.kind === "strong") {
      const el = document.createElement("strong");
      appendInline(el, part.text);
      parent.append(el);
    } else if (part.kind === "em") {
      const el = document.createElement("em");
      appendInline(el, part.text);
      parent.append(el);
    } else {
      const a = document.createElement("a");
      a.textContent = part.text;
      if (SAFE_URL.test(part.href)) {
        a.href = part.href;
        a.target = "_blank";
        a.rel = "noopener";
      }
      parent.append(a);
    }
  }
}

type InlinePart =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "em"; text: string }
  | { kind: "link"; text: string; href: string };

function tokenizeInline(source: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let rest = source;
  const push = (text: string): void => {
    if (text !== "") {
      const last = parts[parts.length - 1];
      if (last?.kind === "text") {
        last.text += text;
      } else {
        parts.push({ kind: "text", text });
      }
    }
  };
  while (rest !== "") {
    const code = rest.match(/^`([^`]+?)`/);
    if (code) {
      parts.push({ kind: "code", text: code[1] ?? "" });
      rest = rest.slice(code[0].length);
      continue;
    }
    const link = rest.match(/^\[([^\]]*?)\]\((\S+?)(?:\s+"[^"]*?")?\)/);
    if (link) {
      parts.push({ kind: "link", text: link[1] ?? "", href: link[2] ?? "" });
      rest = rest.slice(link[0].length);
      continue;
    }
    const strong = rest.match(/^(\*\*|__)(.+?)\1/);
    if (strong) {
      parts.push({ kind: "strong", text: strong[2] ?? "" });
      rest = rest.slice(strong[0].length);
      continue;
    }
    const em = rest.match(/^([*_])(.+?)\1/);
    if (em) {
      parts.push({ kind: "em", text: em[2] ?? "" });
      rest = rest.slice(em[0].length);
      continue;
    }
    push(rest[0] ?? "");
    rest = rest.slice(1);
  }
  return parts;
}
