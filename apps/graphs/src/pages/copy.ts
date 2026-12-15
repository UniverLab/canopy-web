// SPDX-License-Identifier: Apache-2.0
/**
 * Every English string the catalogue pages render.
 *
 * The pages are template functions over this module: no other file in
 * `pages/` holds page prose, so a Spanish version follows by swapping this
 * one file. The few string *shapes* (an install command, an llms.txt line)
 * live here too, next to the words they are made of.
 */
import type { DocumentKind } from "../../../../src/schema.js";
import type { Doc } from "../documents.js";
import { OFFICIAL_REPOSITORY } from "../lib.js";
import { COLOPHON_LINKS as COLOPHON_SHARED_LINKS } from "../../../../packages/look/colophon/footer.js";

/**
 * The repository the Worker and the JSON Schemas live in. The official
 * *documents* live elsewhere (`OFFICIAL_REPOSITORY`, the public catalogue
 * repository); the schemas stay pinned here, next to the validator that
 * enforces them.
 */
export const SITE_REPOSITORY = "UniverLab/canopy-web";

/** Where the official documents live: the public catalogue repository. */
export const OFFICIAL_HREF = `https://github.com/${OFFICIAL_REPOSITORY}`;

/** The site's name, in the page titles. */
export const SITE_NAME = "graphs.univerlab.org";

/** Suffix for `<title>`: "hello-graph · graphs.univerlab.org". */
export const TITLE_SEPARATOR = " · ";

/** The catalogue in one line: the home's hero, and the meta description. */
export const TAGLINE = "A catalogue of Canopy graphs and nodes.";

/** The home page's title: "Canopy graphs · graphs.univerlab.org". */
export const HOME_TITLE = "Canopy graphs";

/** The Canopy page the colophon links back to. */
export const CANOPY_HREF = "https://univerlab.org/canopy/";

/** The header's two links: Publish (its own page, its own spec) and Source. */
export const PUBLISH_HREF = "/publish";
export const PUBLISH_LABEL = "Publish";
export const SOURCE_HREF = "https://github.com/UniverLab/canopy-web";
export const SOURCE_LABEL = "Source";

/** The search field's visible label. */
export const SEARCH_LABEL = "Search graphs and nodes";

/** The search field's placeholder. */
export const SEARCH_PLACEHOLDER = "hello-graph";

/** The search form's submit button. */
export const SEARCH_BUTTON = "Search";

/** The two tabs over community results. */
export const TOP_TAB = "Top";
export const NEW_TAB = "New";

/** Home section headings: official lists always, community lists when indexed. */
export const OFFICIAL_GRAPHS_HEADING = "Official graphs";
export const OFFICIAL_NODES_HEADING = "Official nodes";
export const COMMUNITY_GRAPHS_HEADING = "Community graphs";
export const COMMUNITY_NODES_HEADING = "Community nodes";

/** Heading over the search results list. */
export const RESULTS_HEADING = "Results";

/** Shown in the Official section when a kind has no documents yet. */
export const EMPTY_OFFICIAL_GRAPHS = "No official graphs published yet.";
export const EMPTY_OFFICIAL_NODES = "No official nodes published yet.";

/** Shown when a search matched nothing. */
export const NO_RESULTS = "No graphs or nodes matched your search.";

/** The document page's meta line. */
export const REPO_LABEL = "Repository";

/** The "Star on GitHub" button. */
export const STAR_BUTTON = "Star on GitHub";

/** Counts, shown only when present. */
export const STARS_LABEL = "stars";
export const DOWNLOADS_LABEL = "downloads";
export const NODES_LABEL = "nodes";

/** The install section and the two command prefixes. */
export const INSTALL_HEADING = "Install";
export const INSTALL_GRAPH_PREFIX = "canopy graph install";
export const INSTALL_NODE_PREFIX = "canopy node install";

/** The label of the install reference line in the markdown twin. */
export const REF_LABEL = "ref";

/** The copy button; `data-copy` carries the command. */
export const COPY_BUTTON = "Copy";

/** The copy button's accessible label. */
export const COPY_ARIA = "Copy the install command to the clipboard";

/** The copy button's confirmation, shown for a moment after a copy. */
export const COPY_DONE = "Copied";

/** The drawing's heading: the plate figure below it. */
export const DRAWING_HEADING = "Drawing";

/**
 * The plate viewport's zoom controls, rendered by the client script
 * (`src/plate/client.ts`) into the document page's figure. The zoom
 * buttons show their glyph with the label as their accessible name;
 * Fit shows its word with the longer label as its name.
 */
export const PLATE_ZOOM_OUT = "Zoom out";
export const PLATE_ZOOM_IN = "Zoom in";
export const PLATE_FIT = "Fit";
export const PLATE_FIT_LABEL = "Fit the graph";
export const PLATE_SHOW_ERROR_EDGES = "Show error edges";

/** The structure section of a graph's markdown twin: nodes and routes as text. */
export const STRUCTURE_HEADING = "Structure";
export const STRUCTURE_NODES_LABEL = "Nodes";
export const STRUCTURE_ENSEMBLES_LABEL = "Ensembles";
export const STRUCTURE_ROUTES_LABEL = "Routes";
export const STRUCTURE_NONE = "none";

/** The agent-nodes section: these are the nodes a harness must run. */
export const AGENT_NODES_HEADING = "Agent nodes";
export const AGENT_NODES_NOTE = "These agent nodes need a harness to run.";

/** The README section heading. */
export const README_HEADING = "README";

/** The transparency section: every command verbatim, every instruction readable. */
export const RUNS_HEADING = "What this runs";

/** The section's anchor: the community warning links to it. */
export const RUNS_SECTION_ID = "what-this-runs";

/** The badge on official documents, next to the name. */
export const OFFICIAL_BADGE = "Official";

/** The community warning: above the install box, and a twin blockquote. */
export const COMMUNITY_WARNING =
  "Community document. UniverLab does not review it. Installing it lets canopy run the " +
  "commands and agent instructions listed below on your machine, with your permissions. " +
  "Read them before you install.";

/** The phrase inside the warning that links to the section. */
export const COMMUNITY_WARNING_LINK = "the commands and agent instructions listed below";

/** The line under a community install command. */
export const RUNS_REVIEW_LINE = `Review "What this runs" first.`;

/** How the section's summary line reads. */
export function runsSummary(commands: number, prompts: number): string {
  return `Runs ${commands} shell commands and ${prompts} agent instructions on your machine.`;
}

/** One attention chip: the word plus the pattern it names. */
export function attentionChip(label: string): string {
  return `attention: ${label}`;
}

/** A builtin preset's stand-in: its text lives in the harness, not the document. */
export function builtinPresetLine(name: string): string {
  return `canopy builtin preset "${name}"`;
}

/** The warning as HTML: the link phrase points at the section. */
export function communityWarningHtml(href: string): string {
  return COMMUNITY_WARNING.replace(
    COMMUNITY_WARNING_LINK,
    `<a href="${href}">${COMMUNITY_WARNING_LINK}</a>`,
  );
}

/** The warning as a twin blockquote line, linking at the section the same way. */
export function communityWarningMarkdown(href: string): string {
  return `> ${COMMUNITY_WARNING.replace(COMMUNITY_WARNING_LINK, `[${COMMUNITY_WARNING_LINK}](${href})`)}`;
}

/**
 * The markdown twin's footer section: every twin ends with the lab's
 * privacy and terms links, the counterpart of the HTML colophon's.
 */
export const MD_FOOTER =
  "## UniverLab\n\n- [Privacy](https://univerlab.org/privacy/)\n- [Terms](https://univerlab.org/terms/)";

/** The datasheet's field labels, in sheet order. */
export const SHEET_KIND = "Kind";
export const SHEET_NAME = "Name";
export const SHEET_REVIEW = "Review";
export const SHEET_SOURCE = "Source";
export const SHEET_REF = "Ref";
export const SHEET_STARS = "Stars";
export const SHEET_NODES = "Nodes";
export const SHEET_EDGES = "Edges";
export const SHEET_ENSEMBLES = "Ensembles";
export const SHEET_AGENTS = "Agent nodes";

/** The cold-start 503: the first scheduled run has not built the index yet. */
export const INDEXING_HEADING = "Indexing the catalogue";
export const INDEXING_BODY = "The catalogue is being indexed — back in a few minutes";

/** The calm 404: no such document. */
export const NOT_FOUND_HEADING = "Not found";
export const NOT_FOUND_BODY = "There is no document at this address. It may have moved or never existed.";

/** The report links a document page carries, and the label of its issue. */
export const REPORT_LABEL = "Report";
export const REPORT_REPO_LABEL = "Report the repository to GitHub";

/** The 410: a document removed from the catalogue after a community report. */
export const BLOCKED_HEADING = "Removed from the catalogue after a community report";
export const BLOCKED_ISSUE_LABEL = "The community report";

/** The llms.txt header line, above one line per document. */
export const LLMS_HEADER = "# graphs.univerlab.org — the Canopy graph and node catalogue.";

/** Search results announce their query through this heading. */
export function resultsFor(q: string): string {
  return q === "" ? RESULTS_HEADING : `${RESULTS_HEADING} for “${q}”`;
}

/** The install command for a document of `kind`. */
export function installCommand(kind: DocumentKind, ref: string): string {
  return `${kind === "graph" ? INSTALL_GRAPH_PREFIX : INSTALL_NODE_PREFIX} ${ref}`;
}

/** One llms.txt line: name, description, ref — tab-separated, one per doc. */
export function llmsLine(doc: Doc, ref: string): string {
  return `${doc.name}\t${doc.description}\t${ref}`;
}

/** How a count reads on a document page: "12 stars". */
export function countLine(label: string, count: number): string {
  return `${count} ${label}`;
}

/** How a graph's nodes read by kind: "agent 2 · check 1 · gate 2". */
export function nodesByKindLine(counts: Array<{ kind: string; count: number }>): string {
  return counts.map(({ kind, count }) => `${kind} ${count}`).join(" · ");
}

/** How a graph's edges read, with the fail-edge count: "5 edges · 1 fail". */
export function edgesLine(total: number, fail: number): string {
  return `${total} edges · ${fail} fail`;
}

/** How one ensemble reads: "reviewers (parallel, 2 members)". */
export function ensembleLine(name: string, strategy: string, members: number): string {
  return `${name} (${strategy}, ${members} members)`;
}

/** The Publish page: how to list a graph or node in the catalogue. */
export const PUBLISH_TITLE = "Publish";
export const PUBLISH_DESCRIPTION = "How to list your graph or node in the catalogue.";
export const PUBLISH_LEDE = "Any public repo can list its graphs and nodes here.";

/** The Publish page's sections, in page order. */
export const PUBLISH_SHARE_HEADING = "What you can share";
export const PUBLISH_PLACE_HEADING = "Where it goes in your repo";
export const PUBLISH_TOPIC_HEADING = "Mark the repo";
export const PUBLISH_CHECK_HEADING = "Check it before sharing";
export const PUBLISH_WHEN_HEADING = "When it shows up";
export const PUBLISH_INSTALL_HEADING = "How people install it";
export const PUBLISH_OFFICIAL_HEADING = "Official documents";
export const PUBLISH_REPORT_HEADING = "Reporting and removal";

/**
 * The Publish page's closing paragraph: reports are GitHub issues, removal
 * is a reviewed pull request to the list the indexer reads, and an author
 * argues on the issue that removed them. Rendered with `blocked.json` as
 * inline code.
 */
export const PUBLISH_REPORT_BODY =
  "Anyone can report a graph or node through the Report link on its page, which opens a " +
  "pre-filled GitHub issue. Maintainers decide whether to remove it by pull request to " +
  "blocked.json, and the indexer honours the list on its next run. An author can appeal " +
  "on the same issue.";

/** The Canopy commands the Publish page shows, beside the install prefixes above. */
export const EXPORT_GRAPH_COMMAND = "canopy graph export";
export const VALIDATE_GRAPH_PREFIX = "canopy graph validate";

/** The example repository and slugs the Publish page installs from. */
export const PUBLISH_EXAMPLE_OWNER = "acme";
export const PUBLISH_EXAMPLE_REPO = "things";
export const PUBLISH_EXAMPLE_GRAPH = "flow";
export const PUBLISH_EXAMPLE_NODE = "cool-node";

/** The fields of a node document, as the share section lists them. */
export const PUBLISH_NODE_FIELDS = ["format_version", "name", "kind", "config", "description", "preset"];

/** The harness keys a shared document never carries. */
export const PUBLISH_BARE_KEYS = ["platform", "model", "cli"];

/** The JSON Schemas, at `main` in this repo, as raw file URLs. */
export const SCHEMA_GRAPH_URL =
  `https://raw.githubusercontent.com/${SITE_REPOSITORY}/main/schema/graph.schema.json`;
export const SCHEMA_NODE_URL =
  `https://raw.githubusercontent.com/${SITE_REPOSITORY}/main/schema/node.schema.json`;

/** The schema link labels. */
export const SCHEMA_GRAPH_LABEL = "graph.schema.json";
export const SCHEMA_NODE_LABEL = "node.schema.json";

/** What you can share: a graph is the export of the export command. */
export function publishShareGraph(file: string): string {
  return `A graph is a ${file} file. It is the export of:`;
}

/** What you can share: a node carries its fields and nothing else. */
export function publishShareNode(file: string): string {
  return (
    `A node is a ${file} file. It carries format_version, name, kind and config, ` +
    `with an optional description and preset.`
  );
}

/** What you can share: shared documents stay harness-free. */
export const PUBLISH_SHARE_BARE =
  "Shared documents never carry platform, model or cli. The person who installs chooses the harnesses.";

/** Where it goes: the graph path, over the path the search reads. */
export function publishPlaceGraph(path: string): string {
  return `Put the graph at ${path}.`;
}

/** Where it goes: the node path, over the path the search reads. */
export function publishPlaceNode(path: string): string {
  return `Put the node at ${path}.`;
}

/** Where it goes: every document folder carries its README. */
export const PUBLISH_PLACE_README = "Add a README.md in the same folder. It says what the document does.";

/** Where it goes: the slug equals the name and matches the slug rule. */
export function publishPlaceSlug(pattern: string): string {
  return `The <slug> in the path equals the document's name. It matches ${pattern}.`;
}

/** Mark the repo: listing needs a public repository. */
export const PUBLISH_TOPIC_PUBLIC = "The repo must be public.";

/** Mark the repo: the topic that lists it, over the search's own topic. */
export function publishTopicStep(topic: string): string {
  return `Add the ${topic} topic on GitHub. Find it under Settings → About → Topics.`;
}

/** Check it before sharing: the validator reports every problem with its path. */
export const PUBLISH_CHECK_VALIDATE =
  "Check the file with canopy 3.2 or later. It reports every problem with its path:";

/** Check it before sharing: or read the file against the JSON Schemas. */
export function publishCheckSchemas(graphLabel: string, nodeLabel: string): string {
  return `Or check the file against the JSON Schemas: ${graphLabel} and ${nodeLabel}.`;
}

/** When it shows up: GitHub indexes a new topic within minutes. */
export const PUBLISH_WHEN_INDEX = "GitHub indexes a new topic within minutes.";

/** When it shows up: over the minutes between scheduled index builds. */
export function publishWhenIndex(minutes: number): string {
  return `The catalogue re-indexes every ${minutes} minutes, so new documents appear within ${minutes} minutes.`;
}

/** How people install it: the graph installs by owner, repo and slug. */
export const PUBLISH_INSTALL_GRAPH = "People install the graph with:";

/** How people install it: the node installs the same way. */
export const PUBLISH_INSTALL_NODE = "People install the node with:";

/** How people install it: the same commands the document pages print. */
export const PUBLISH_INSTALL_SAME = "The commands are the same ones each document page prints.";

/**
 * The Publish page's Official section: official documents live in the
 * public catalogue repository and are proposed by pull request there;
 * forking it (or using it as a template) is the quickest way to start a
 * graphs repo.
 */
export function publishOfficial(repo: string): string {
  return (
    `Official documents live in ${repo}. They are proposed by pull request there, and ` +
    `forking ${repo} — or using it as a template — is the quickest way to start a graphs repo.`
  );
}

/**
 * The Publish page's Official follow-up: the pattern pages are editorial
 * content of this site, authored in this repo under
 * `apps/graphs/patterns/` — one `<slug>.md` plus its `<slug>.figure.json`
 * — and proposed by pull request there. Rendered with the directory and
 * both file shapes as inline code.
 */
export const PUBLISH_PATTERNS_BODY =
  "The pattern pages (/patterns) are editorial content of this site, not installable documents. " +
  "They are authored in this repo under apps/graphs/patterns/ — one <slug>.md plus its " +
  "<slug>.figure.json — and proposed by pull request there.";

/** The code spans the patterns paragraph sets as inline code. */
export const PUBLISH_PATTERNS_SPANS = ["apps/graphs/patterns/", "<slug>.md", "<slug>.figure.json"];

/** The home twin's pointer to the Publish page, over its label and href. */
export function homePublishLine(label: string, href: string): string {
  return `Share your own: [${label}](${href})`;
}

/* ── Patterns (/patterns) ───────────────────────────────────────────────
 * Every string the pattern pages render: the list of cards, one pattern
 * page with its figure plate, the Implemented-by rows and the Patterns
 * back-link on document pages.
 */

/** The patterns list: its route, its header link beside Publish, its h1. */
export const PATTERNS_HREF = "/patterns";
export const PATTERNS_LABEL = "Patterns";
export const PATTERNS_TITLE = "Patterns";

/** The list page's meta description and its one-line lede. */
export const PATTERNS_DESCRIPTION = "Evergreen pages on the agent-orchestration patterns the lab runs.";
export const PATTERNS_LEDE = "Evergreen pages on the agent-orchestration patterns the lab runs. Each one opens with its drawing.";

/** Shown on the list when no pattern page has been indexed yet. */
export const PATTERNS_EMPTY = "No patterns published yet.";

/** The home page's pointer to the list, over its lead and link. */
export const PATTERNS_HOME_LEAD = "The lab's orchestration patterns:";

/** The home twin's pointer to the list, over its label and href. */
export function homePatternsLine(label: string, href: string): string {
  return `The lab's orchestration patterns: [${label}](${href})`;
}

/** The one-line notice every experiment page carries under its badge. */
export const EXPERIMENT_NOTICE = "Experiment: this pattern is not yet proven in the lab.";

/** The sources section: the lab's reading behind the page. */
export const PATTERN_SOURCES_HEADING = "Sources";

/** The section naming the catalogue documents that implement the pattern. */
export const IMPLEMENTED_BY_HEADING = "Implemented by";

/** Shown when nothing in the catalogue implements the pattern yet. */
export const PATTERNS_NO_IMPLEMENTS = "No catalogue document implements this pattern yet.";

/** A ref the index does not know, listed as text beside the ref itself. */
export const PATTERN_MISSING_REF = "not in the catalogue yet";

/** The datasheet field linking a document page back to its patterns. */
export const PATTERNS_SHEET_LABEL = "Patterns";

/** The twin's figure section: the drawing as a fenced JSON block. */
export const PATTERN_FIGURE_HEADING = "Figure";

/** The llms.txt section heading over the pattern lines. */
export const LLMS_PATTERNS_HEADING = "Patterns";

/** One llms.txt pattern line: title, summary, page path — tab-separated. */
export function llmsPatternLine(title: string, summary: string, slug: string): string {
  return `${title}\t${summary}\t${PATTERNS_HREF}/${slug}`;
}

/* ── Review verdicts and transparency (/transparency) ───────────────────
 * Every string the verdict badge and the transparency page render: the
 * badge line over the model that wrote it, the indexing story, how the
 * review works, and the verdict list with hash and date.
 */

/** The transparency page: its route, its header link, its h1, its meta description. */
export const TRANSPARENCY_HREF = "/transparency";
export const TRANSPARENCY_LABEL = "Transparency";
export const TRANSPARENCY_TITLE = "Transparency";
export const TRANSPARENCY_DESCRIPTION =
  "How the catalogue is indexed, how the model review works, a summary of its verdicts and the latest few.";

/** The transparency lede: what the page promises. */
export const TRANSPARENCY_LEDE =
  "How this catalogue is built, what the model review is and is not, the exact prompt it runs, a summary of its verdicts and the latest few.";

/** The transparency sections, in page order. */
export const TRANSPARENCY_INDEX_HEADING = "How the catalogue is built";
export const TRANSPARENCY_REVIEW_HEADING = "How the review works";
export const TRANSPARENCY_PROMPT_HEADING = "The review prompt";
export const TRANSPARENCY_VERDICTS_HEADING = "The latest verdicts";
export const TRANSPARENCY_DIAGRAM_HEADING = "Indexing diagram";

/** The indexing story, one paragraph per step, in run order. */
export const TRANSPARENCY_CRON_BODY =
  "A Cron Trigger wakes the Worker every 15 minutes. Until the first run lands, data routes answer 503 and ask the client to retry.";
export const TRANSPARENCY_DISCOVERY_BODY =
  "The run reads the community removal list first, then discovers every repository tagged with the catalogue topic, best starred first, paging to GitHub's 1,000-result cap.";
export const TRANSPARENCY_FETCH_BODY =
  "It reads each repository's document folders — one GraphQL answer per repository when it has a token, folder by folder over REST when it does not — visiting only repositories that changed or were never read, oldest visit first.";
export const TRANSPARENCY_VALIDATE_BODY =
  "Every document is validated against the JSON Schemas before it is indexed. Invalid documents are recorded in the run's accounting and left out, never served.";
export const TRANSPARENCY_WRITES_BODY =
  "The run writes the catalogue into KV: the index entries, one key per document plus its README, one key per blocked entry, and the run's accounting. Fingerprints keep an unchanged run to a single write.";
export const TRANSPARENCY_SERVE_BODY =
  "Pages, API answers and install redirects are then served from KV and never spend GitHub quota on traffic. The index is the only thing traffic reads.";
export const TRANSPARENCY_HOOK_BODY =
  "The model review hooks in after those writes land, so it never blocks them: it scans the newest unscanned documents, up to the per-run cap, and writes verdicts and pattern links beside the catalogue.";

/** How the review works, one paragraph per rule. */
export const TRANSPARENCY_REVIEW_MODEL_BODY =
  "A configured provider reads each unscanned document's install-review facts — shell commands, prompt excerpts, attention marks — and answers which bundled patterns the graph uses plus one fuzzy verdict. Nodes carry no patterns.";
export const TRANSPARENCY_REVIEW_HASH_BODY =
  "A document is reviewed when its content hash differs from the last reviewed hash, or when the review prompt changed since it was last reviewed. The verdict, detected patterns, scanned hash, prompt version, model name and review date are stored alongside the document and refreshed on content or prompt change only.";
export const TRANSPARENCY_REVIEW_BUDGET_BODY =
  "The pass is budgeted: a per-run scan cap takes the newest unscanned documents first, and API failures, timeouts or missing credits leave those documents unreviewed, without touching the index path.";
export const TRANSPARENCY_REVIEW_ADVISORY_BODY =
  "Verdicts are advisory only, an opinion never a certification: they never block installs or delist documents. The human install review stays the gate. Unreviewed documents show no badge.";

/** The prompt section's line over the versioned prompt below it. */
export function transparencyPromptLine(version: string): string {
  return `Version ${version}, exactly as the Worker sends it — placeholders filled per document:`;
}

/** The verdict labels, as the badge and the list show them. */
export const VERDICT_SAFE_LABEL = "Looks safe";
export const VERDICT_LOOK_LABEL = "Needs a look";
export const VERDICT_FLAGGED_LABEL = "Flagged";

/** The badge line over the model that wrote it. */
export function verdictOf(model: string): string {
  return `Verdict of ${model}`;
}

/** Shown when no document has been reviewed yet. */
export const TRANSPARENCY_NO_VERDICTS = "No documents reviewed yet.";

/** The line under the verdict list pointing each document at its own page. */
export const TRANSPARENCY_VERDICTS_OWN_PAGE =
  "Every document's own page carries its verdict, with its hash and date";

/** The link label after that line: back to the catalogue index. */
export const TRANSPARENCY_VERDICTS_CATALOGUE_LABEL = "browse the catalogue";

/** The summary over the verdict list: totals first, then one count per verdict. */
export function transparencyVerdictsSummary(total: number, parts: string[]): string {
  return `${total} documents reviewed — ${parts.join(", ")}.`;
}

/** One verdict row's hash and date labels. */
export const VERDICT_HASH_LABEL = "hash";
export const VERDICT_DATE_LABEL = "reviewed";

/**
 * The UniverLab colophon: the product line, its experiment and its links.
 * Last in this module so the links can name the transparency page above.
 * The UniverLab links come from the one shared colophon list; only the
 * catalogue's own Transparency page is appended here.
 */
export const COLOPHON_PRODUCT = "Canopy graphs";
export const COLOPHON_EXP = "EXP-001";
export const COLOPHON_LINKS: Array<{ label: string; href: string }> = [
  ...COLOPHON_SHARED_LINKS,
  { label: TRANSPARENCY_LABEL, href: TRANSPARENCY_HREF },
];
