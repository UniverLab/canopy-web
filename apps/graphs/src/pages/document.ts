// SPDX-License-Identifier: Apache-2.0
/**
 * The document page: the plate, the datasheet, the README and "what this
 * runs", rendered from one validated document.
 *
 * `/g` and `/n` both come through `documentPage`, so a shared document
 * reads the same wherever it is reached.
 */
import { type GraphDocument, type NodeDocument, structureOf } from "../../../../packages/plate/document.js";
import { renderNodePlate, renderPlate } from "../../../../packages/plate/render.js";
import { mulberry32 } from "../../../../packages/plate/walk.js";
import { iconSvg } from "../../../../packages/look/icon-svg.js";
import type { DocumentKind, JsonValue } from "../../../../src/schema.js";
import type { Doc } from "../documents.js";
import { isArray, isRecord, isString, stringField } from "../json.js";
import { VERDICT_LABELS, type StoredReview } from "../review.js";
import { escapeHtml, renderMarkdown } from "./md.js";
import { copyButton } from "./look.js";
import { pagePath, type PageRef } from "./ref.js";
import { reviewPill, reviewerOf } from "./review-badge.js";
import { reportUrl, REPORT_REPOSITORY_HREF } from "./report.js";
import { linkAttrs, type Page } from "./layout.js";
import { attentionFor, type RunCommand, type RunPrompt, runsOf } from "./runs.js";
import {
  INSTALL_HEADING,
  OFFICIAL_BADGE,
  PATTERNS_SHEET_LABEL,
  PLATE_SHOW_ERROR_EDGES,
  README_HEADING,
  REPORT_LABEL,
  REPORT_REPO_LABEL,
  RUNS_HEADING,
  RUNS_REVIEW_LINE,
  RUNS_SECTION_ID,
  SHEET_AGENTS,
  SHEET_EDGES,
  SHEET_ENSEMBLES,
  SHEET_KIND,
  SHEET_NAME,
  SHEET_NODES,
  SHEET_REF,
  SHEET_REVIEW,
  SHEET_SOURCE,
  SHEET_STARS,
  SITE_NAME,
  STARS_LABEL,
  STAR_BUTTON,
  VERDICT_DATE_LABEL,
  VERDICT_HASH_LABEL,
  attentionChip,
  builtinPresetLine,
  communityWarningHtml,
  communityWarningMarkdown,
  countLine,
  edgesLine,
  ensembleLine,
  installCommand,
  nodesByKindLine,
  runsSummary,
} from "./copy.js";

/**
 * Inline markers a CommonMark reader would act on: backslash, brackets, backtick
 * (code spans), `<` (autolinks and raw HTML), and emphasis `*` and `_`. Each is
 * backslashed, so the reader sees the author's character. An `&` is marked only
 * when it would open an entity, and a `#` only when it would close a heading.
 */
const INLINE_MARKER = /[\\[\]`<*_]|&(?=#?[A-Za-z0-9]+;)|(?<=\s)#(?=#*$)/g;

/**
 * A block marker at the start of the text: a heading, quote, bullet, setext
 * underline, or an ordered-list number with its `.` or `)`. Only the first
 * such marker is escaped; the rest of the text is inline.
 */
const LEADING_BLOCK_MARKER = /^(\s*)(?:([#>+=-])|(\d+)([.)]))/;

/** Backslash the block marker that opens the text, if there is one. */
function escapeLeadingBlock(text: string): string {
  return text.replace(LEADING_BLOCK_MARKER, (_match, space: string, mark?: string, digits?: string, delim?: string) =>
    mark !== undefined ? `${space}\\${mark}` : `${space}${digits}\\${delim}`,
  );
}

/**
 * One line of twin text: flattened, with the markdown the author wrote
 * backslashed, so the line makes no link, image, code span or raw HTML from it
 * and reads back as the author wrote it.
 */
export function mdText(text: string): string {
  const flat = text.replace(/\r\n|\r|\n/g, " ");
  return escapeLeadingBlock(flat.replace(INLINE_MARKER, (marker) => `\\${marker}`));
}

/** An external link: its words, then the arrow that says it leaves the site. */
function externalLink(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}"${linkAttrs(href)}>${escapeHtml(label)}${iconSvg("arrowUpRight")}</a>`;
}

/** The agent nodes a harness will have to run; empty for node documents. */
function agentNames(document: unknown): string[] {
  if (!isRecord(document) || !isArray(document["nodes"])) {
    return [];
  }
  return document["nodes"].flatMap((node) =>
    isRecord(node) && stringField(node, "kind") === "agent" && isString(node["name"])
      ? [node["name"]]
      : [],
  );
}

/**
 * The plate figure for a document page: the graph plate, or the one node —
 * the one horizontal drawing at every size, inside the pan-and-zoom
 * viewport. The figure is focusable, so the keyboard reaches the stage;
 * the client (`/look/plate.js`) mounts on `data-plate`, and without it
 * the viewport scrolls at scale 1.
 */
function plateFigure(document: JsonValue, kind: PageRef["kind"]): string {
  // The data layer only serves validated documents, so the cast is honest;
  // the renderers stay total and draw nothing when it is not. A fresh
  // seed every render, so the walk looks alive across reloads.
  const seed = Date.now() >>> 0;
  // The marker ids ride the same seed as a tag, so this figure never
  // shares an id with another plate on the page.
  const markerSeed = `plate-${seed.toString(36)}`;
  const horizontal = kind === "graph"
    ? renderPlate(document as unknown as GraphDocument, undefined, mulberry32(seed), markerSeed)
    : renderNodePlate(document as unknown as NodeDocument, markerSeed);
  if (horizontal === "") {
    return "";
  }
  // Graph pages carry their document for the error-edges toggle: the
  // client re-renders from this script with the same seed and markers.
  const docScript = kind === "graph"
    ? `<script type="application/json" data-plate-doc data-seed="${seed}" data-marker="${markerSeed}">` +
      `${JSON.stringify(document).replace(/</g, "\\u003c")}</script>`
    : "";
  return `<figure class="plate" tabindex="0" data-plate>${horizontal}${docScript}</figure>`;
}

/** One datasheet field: the label and its already-escaped HTML value. */
function sheetField(label: string, value: string): string {
  return `<div class="field"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
}

/** A graph's node counts by kind, in first-appearance order. */
function nodesByKind(document: JsonValue): Array<{ kind: string; count: number }> {
  const structure = structureOf(document);
  if (structure === null) {
    return [];
  }
  const counts = new Map<string, number>();
  for (const node of structure.nodes) {
    counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

/**
 * One command of the runs section: its node or hook title, the attention
 * chips it earned, and its verbatim text in a mono block, always expanded.
 */
function commandBlock(command: RunCommand): string {
  const chips = attentionFor(command.text)
    .map((label) => `<span class="attention-chip">${escapeHtml(attentionChip(label))}</span>`)
    .join(" ");
  const marks = chips === "" ? "" : ` ${chips}`;
  return (
    `<div class="run">` +
    `<p class="run-where">${escapeHtml(command.where)}${marks}</p>` +
    `<pre class="run-command"><code>${escapeHtml(command.text)}</code></pre>` +
    `</div>`
  );
}

/**
 * One agent instruction of the runs section: its node title and its full
 * text in a mono block, always expanded. A builtin preset has no text in
 * the document, so it names itself instead.
 */
function promptBlock(prompt: RunPrompt): string {
  const body = prompt.source === "builtin"
    ? `<p class="run-builtin">${escapeHtml(builtinPresetLine(prompt.text))}</p>`
    : `<pre class="run-prompt-text"><code>${escapeHtml(prompt.text)}</code></pre>`;
  return (
    `<div class="run">` +
    `<p class="run-where">${escapeHtml(prompt.where)}</p>` +
    body +
    `</div>`
  );
}

/**
 * The transparency section, after the README: the summary line, every
 * command verbatim, every agent instruction readable. Even an empty
 * document states its counts, so the absence of runs is visible too.
 * On community documents the summary carries the warn tint.
 */
function runsSectionHtml(kind: DocumentKind, document: JsonValue, community: boolean): string {
  const runs = runsOf(kind, document);
  const summaryClass = community ? "runs-summary runs-community" : "runs-summary";
  return [
    `<section class="runs" id="${RUNS_SECTION_ID}">`,
    `<h2 class="kicker">${iconSvg("terminal")}<span>${RUNS_HEADING}</span></h2>`,
    `<p class="${summaryClass}">${escapeHtml(runsSummary(runs.commands.length, runs.prompts.length))}</p>`,
    ...runs.commands.map(commandBlock),
    ...runs.prompts.map(promptBlock),
    `</section>`,
  ].join("\n");
}

/**
 * One fenced block for the twin: the fence outgrows any backtick run the
 * text carries, so a command containing ``` stays one block.
 */
export function fencedBlock(info: string, text: string): string[] {
  const longest = (text.match(/`+/g) ?? []).reduce((found, run) => Math.max(found, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [`${fence}${info}`, text, fence, ``];
}

/**
 * The same section for the markdown twin: commands and prompts in fenced
 * blocks under their titles, attention marks as plain lines, so an agent
 * reading the twin sees what the page shows.
 */
function runsSectionMarkdown(kind: DocumentKind, document: JsonValue): string {
  const runs = runsOf(kind, document);
  const lines = [
    `## ${RUNS_HEADING}`,
    ``,
    runsSummary(runs.commands.length, runs.prompts.length),
    ``,
  ];
  for (const command of runs.commands) {
    lines.push(`### ${mdText(command.where)}`, ``, ...fencedBlock("sh", command.text));
    const marks = attentionFor(command.text);
    if (marks.length > 0) {
      lines.push(`Attention: ${marks.join(", ")}.`, ``);
    }
  }
  for (const prompt of runs.prompts) {
    const text = prompt.source === "builtin" ? builtinPresetLine(prompt.text) : prompt.text;
    lines.push(`### ${mdText(prompt.where)}`, ``, ...fencedBlock("text", text));
  }
  return lines.join("\n").trimEnd();
}

/** The public address of a document page: the URL a report names. */
function pageUrlOf(ref: PageRef): string {
  return `https://${SITE_NAME}${pagePath(ref)}`;
}

/**
 * The options one document page takes beyond its document: the pattern
 * pages whose `implements` names this document, and the model review.
 */
export interface DocumentPageOptions {
  /** The pattern pages whose `implements` names this document, if any. */
  patterns?: Array<{ slug: string; title: string }>;
  /** The model review, when the document was reviewed; unreviewed shows no badge. */
  review?: StoredReview | null;
}

/**
 * The datasheet beside the plate: kind, name, the verdict pill when
 * reviewed (with the reasons under it for a careful or flagged verdict),
 * source, ref and stars, then — for graphs — nodes by kind, edges with the
 * fail count, ensembles and the agent nodes a harness must run, then
 * install and the report link. A field with no data is omitted, never
 * printed as a placeholder.
 */
function datasheet(
  doc: Doc,
  document: JsonValue,
  ref: PageRef,
  options: {
    patterns: Array<{ slug: string; title: string }>;
    review: StoredReview | null;
  },
): { html: string; lines: string[] } {
  const install = installCommand(ref.kind, ref.ref);
  const kindMark = iconSvg(ref.kind === "graph" ? "workflow" : "box");
  const fields: string[] = [
    sheetField(SHEET_KIND, `${kindMark} ${escapeHtml(ref.kind)}`),
    sheetField(SHEET_NAME, escapeHtml(doc.name)),
  ];
  const lines = [
    `- ${SHEET_KIND}: ${ref.kind}`,
    `- ${SHEET_NAME}: ${mdText(doc.name)}`,
  ];
  const review = options.review;
  if (review !== null) {
    const reasons = review.reasons !== "" &&
        (review.verdict === "flagged" || review.verdict === "needs-look")
      ? `<p class="review-reasons">${escapeHtml(review.reasons)}</p>`
      : "";
    const meta =
      `<br><span class="verdict-meta">${escapeHtml(VERDICT_HASH_LABEL)}: ` +
      `${escapeHtml(review.hash)} · ${escapeHtml(VERDICT_DATE_LABEL)}: ${escapeHtml(review.reviewed_at)}</span>`;
    fields.push(sheetField(SHEET_REVIEW, `${reviewPill(review)}${reasons}${meta}`));
    lines.push(
      `- ${SHEET_REVIEW}: ${VERDICT_LABELS[review.verdict]} (${reviewerOf(review.model)}, ${review.model})` +
        ` — ${VERDICT_HASH_LABEL}: ${review.hash} · ${VERDICT_DATE_LABEL}: ${review.reviewed_at}`,
    );
    if (reasons !== "") {
      lines.push(`  ${mdText(review.reasons)}`);
    }
  }
  fields.push(sheetField(SHEET_SOURCE, externalLink(ref.repoUrl, doc.repo)));
  lines.push(`- ${SHEET_SOURCE}: ${ref.repoUrl}`);
  if (doc.sourceRef !== null) {
    fields.push(sheetField(SHEET_REF, escapeHtml(doc.sourceRef)));
    lines.push(`- ${SHEET_REF}: ${doc.sourceRef}`);
  }
  if (doc.stars !== null) {
    fields.push(sheetField(SHEET_STARS, `${iconSvg("star")} ${escapeHtml(countLine(STARS_LABEL, doc.stars))}`));
    lines.push(`- ${SHEET_STARS}: ${countLine(STARS_LABEL, doc.stars)}`);
  }
  if (ref.kind === "graph") {
    const kinds = nodesByKind(document);
    if (kinds.length > 0) {
      fields.push(sheetField(SHEET_NODES, escapeHtml(nodesByKindLine(kinds))));
      lines.push(`- ${SHEET_NODES}: ${nodesByKindLine(kinds)}`);
    }
    const structure = structureOf(document);
    if (structure !== null) {
      const fail = structure.routes.filter((route) => route.via === "fail").length;
      fields.push(sheetField(SHEET_EDGES, escapeHtml(edgesLine(structure.routes.length, fail))));
      lines.push(`- ${SHEET_EDGES}: ${edgesLine(structure.routes.length, fail)}`);
    }
    const ensembles = structure?.ensembles ?? [];
    if (ensembles.length > 0) {
      const text = ensembles
        .map((ensemble) => ensembleLine(ensemble.name, ensemble.strategy, ensemble.members))
        .join(", ");
      fields.push(sheetField(SHEET_ENSEMBLES, escapeHtml(text)));
      lines.push(`- ${SHEET_ENSEMBLES}: ${mdText(text)}`);
    }
    const agents = agentNames(document);
    if (agents.length > 0) {
      fields.push(sheetField(SHEET_AGENTS, escapeHtml(agents.join(", "))));
      lines.push(`- ${SHEET_AGENTS}: ${agents.join(", ")}`);
    }
  }
  if (options.patterns.length > 0) {
    const links = options.patterns
      .map((pattern) => `<a href="/patterns/${escapeHtml(pattern.slug)}">${escapeHtml(pattern.title)}</a>`)
      .join(", ");
    fields.push(sheetField(PATTERNS_SHEET_LABEL, links));
    lines.push(
      `- ${PATTERNS_SHEET_LABEL}: ${options.patterns.map((pattern) => `[${mdText(pattern.title)}](/patterns/${pattern.slug})`).join(", ")}`,
    );
  }
  const installBox =
    `<span class="row-install"><code>${escapeHtml(install)}</code>${copyButton(install)}</span>` +
    (doc.official ? "" : `<p class="install-review">${escapeHtml(RUNS_REVIEW_LINE)}</p>`);
  fields.push(sheetField(INSTALL_HEADING, installBox));

  // Reporting is GitHub's: the link pre-fills the issue form with this
  // page's address, kind and source. A community page also points at
  // GitHub's own report form for the repository behind the document.
  const report = reportUrl(ref.kind, ref.owner, ref.repo, ref.slug, pageUrlOf(ref));
  fields.push(sheetField(REPORT_LABEL, `${iconSvg("flag")} ${externalLink(report, REPORT_LABEL)}`));
  lines.push(`- ${REPORT_LABEL}: [${REPORT_LABEL}](${report})`);
  if (!doc.official) {
    fields.push(
      sheetField(REPORT_REPO_LABEL, externalLink(REPORT_REPOSITORY_HREF, REPORT_REPO_LABEL)),
    );
    lines.push(`- ${REPORT_REPO_LABEL}: ${REPORT_REPOSITORY_HREF}`);
  }
  return { html: `<dl class="sheet">${fields.join("")}</dl>`, lines };
}

/**
 * One document page: title, star button, the community warning above the
 * install box, the plate beside its datasheet, the README, then what the
 * document runs. Official pages carry the badge and no warning.
 */
export function documentPage(
  doc: Doc,
  document: JsonValue,
  ref: PageRef,
  options: DocumentPageOptions = {},
): Page {
  const install = installCommand(ref.kind, ref.ref);
  const sheet = datasheet(doc, document, ref, {
    patterns: options.patterns ?? [],
    review: options.review ?? null,
  });
  const badge = doc.official
    ? ` <span class="badge-official">${iconSvg("badgeCheck")}<span>${OFFICIAL_BADGE}</span></span>`
    : "";
  const warning = doc.official
    ? ""
    : `<aside class="community-warning" role="note">` +
      `${iconSvg("triangleAlert")}<p>${communityWarningHtml(`#${RUNS_SECTION_ID}`)}</p></aside>`;
  const runs = runsSectionHtml(ref.kind, document, !doc.official);
  const readme = doc.readme.trim() === ""
    ? ""
    : `<h2 class="kicker">${iconSvg("bookOpen")}<span>${README_HEADING}</span></h2>\n` +
      `<div class="readme">${renderMarkdown(doc.readme)}</div>`;
  // One action under the description: Star on the repository.
  const actions =
    `<p><a class="button" href="${ref.repoUrl}"${linkAttrs(ref.repoUrl)}>${iconSvg("star")}<span>${STAR_BUTTON}</span></a></p>`;

  const plate = plateFigure(document, ref.kind);
  const plateToggle = ref.kind === "graph" && plate !== ""
    ? `<div class="plate-options"><label class="plate-error-toggle">` +
      `<input type="checkbox" id="plate-error-edges">${escapeHtml(PLATE_SHOW_ERROR_EDGES)}</label></div>`
    : "";
  const html = [
    `<h1 class="doc-title">${escapeHtml(doc.name)}${badge}</h1>`,
    `<p class="description">${escapeHtml(doc.description)}</p>`,
    actions,
    warning,
    plateToggle,
    `<div class="doc-cols">`,
    plate,
    sheet.html,
    `</div>`,
    readme,
    runs,
  ].filter((block) => block !== "").join("\n");

  const markdown = [
    `# ${doc.name}`,
    ``,
    doc.description,
    ``,
    ...(doc.official ? [] : [communityWarningMarkdown(`#${RUNS_SECTION_ID}`), ``]),
    ...sheet.lines,
    ``,
    `## ${INSTALL_HEADING}`,
    ``,
    `    ${install}`,
    ...(doc.official ? [] : [RUNS_REVIEW_LINE]),
    ``,
    ...(readme === ""
      ? []
      : [
        `## ${README_HEADING}`,
        ``,
        doc.readme.endsWith("\n") ? doc.readme : `${doc.readme}\n`,
        ``,
      ]),
    runsSectionMarkdown(ref.kind, document),
  ].join("\n");

  return {
    title: doc.name,
    description: doc.description,
    html,
    markdown,
    // The plate viewport's client: a deferred self-mounting script,
    // no inline bootstrap.
    scripts: ["/look/plate.js"],
  };
}
