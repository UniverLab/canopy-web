// SPDX-License-Identifier: Apache-2.0
/**
 * The consent page of GET/POST /oauth/authorize. It names the client as the
 * name the client gives itself, shows the host of the redirect URI as the
 * address that receives the access, explains each scope, and offers the
 * user's connected computers as radio buttons (or the one the request fixed).
 * Every string from the client is escaped; the page runs no script.
 */
import type { ClientMetadata } from "./oauth-client.js";
import type { AuthorizeParams } from "./oauth-routes.js";
import { applySecurityHeaders, type HostItem } from "./protocol.js";

/** What the page shows beyond the request: the user's live computers and an optional notice. */
export interface ConsentView {
  hosts: HostItem[];
  message?: string;
}

const NO_STORE = { "cache-control": "no-store" };

/** One sentence per scope, as the user reads it before allowing access. */
const SCOPE_TEXT: Record<string, string> = {
  read: "See sessions, graphs and their results.",
  orchestrate: "Start and change graphs and write to sessions. This is the same as access to the computer.",
  "workspace-read": "Read files of the projects.",
  "workspace-write": "Change files of the projects.",
  exec: "Run commands on the computer.",
};

/** Escape the five HTML-significant characters of a text or attribute value. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** The host (with port) of a redirect URI, or the URI itself when it does not parse. */
function redirectHost(redirectUri: string): string {
  try {
    return new URL(redirectUri).host;
  } catch {
    return redirectUri;
  }
}

/** The authorize request again, as a relative URL, for the no-computer link. */
function authorizeHref(params: AuthorizeParams): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    code_challenge: params.code_challenge,
    code_challenge_method: "S256",
  });
  if (params.state !== null) {
    query.set("state", params.state);
  }
  if (params.fixed_host !== "") {
    query.set("host_id", params.fixed_host);
  }
  query.set("scope", params.scopes.join(" "));
  return `/oauth/authorize?${query.toString()}`;
}

/** The hidden fields that carry the request and its signature to the decision. */
function hiddenFields(params: AuthorizeParams, mac: string): string {
  const hidden: Record<string, string> = {
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    code_challenge: params.code_challenge,
    code_challenge_method: "S256",
    response_type: "code",
    scope: params.scopes.join(" "),
    state: params.state ?? "",
    fixed_host: params.fixed_host,
    sig: mac,
  };
  return Object.entries(hidden)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");
}

/** The computer part: the fixed computer's label, or one radio per live computer. */
function computerSection(params: AuthorizeParams, hosts: HostItem[]): string {
  if (params.fixed_host !== "") {
    const fixed = hosts.find((host) => host.host_id === params.fixed_host);
    const label = escapeHtml(fixed?.label || params.fixed_host);
    return `<p>This request is for the computer <strong>${label}</strong>.</p>` +
      `<input type="hidden" name="host_id" value="${escapeHtml(params.fixed_host)}">`;
  }
  const single = hosts.length === 1;
  const rows = hosts
    .map((host) => {
      const checked = single ? " checked" : "";
      return `<label class="row"><input type="radio" name="host_id" required value="${escapeHtml(host.host_id)}"${checked}>` +
        `<span>${escapeHtml(host.label || host.host_id)}</span></label>`;
    })
    .join("");
  return `<fieldset><legend>Which computer should this client reach?</legend>${rows}</fieldset>`;
}

/** The page body when no computer is connected: an explanation and one link to retry. */
function noComputerSection(params: AuthorizeParams): string {
  return `<p><strong>No computer is connected.</strong></p>` +
    `<p>Open Canopy and turn the Remote on, then try again.</p>` +
    `<p><a class="button" href="${escapeHtml(authorizeHref(params))}">Try again</a></p>`;
}

/** The scope list, one sentence each. */
function scopeSection(params: AuthorizeParams): string {
  const items = params.scopes
    .map((scope) => `<li><code>${escapeHtml(scope)}</code>: ${escapeHtml(SCOPE_TEXT[scope] ?? "")}</li>`)
    .join("");
  return `<p>It asks for:</p><ul>${items}</ul>`;
}

/** The consent page's style: the Remote's surface tokens, dark by default and light on request. */
const PAGE_STYLE = `
:root { color-scheme: light dark; --bg: #f4f8f7; --raise: #ffffff; --ink: #0b1f1e; --muted: #4b5f5d;
  --line: rgba(0,0,0,.16); --accent: #1f7a73; --accent-ink: #ffffff; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #012624; --raise: #003734; --ink: #edfffe; --muted: #bbc7c6;
    --line: rgba(255,255,255,.10); --accent: #3fb8b0; --accent-ink: #011d1c; }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 1rem; background: var(--bg); color: var(--ink);
  font-family: 'EB Garamond', Garamond, Georgia, serif; font-size: 1.05rem; line-height: 1.45; }
main { max-width: 34rem; margin: 0 auto; overflow-wrap: anywhere; }
h1 { font-family: 'Old Standard TT', Georgia, serif; font-size: 1.5rem; margin: .5rem 0 1rem; }
.target { font-size: 1.25rem; padding: .75rem 1rem; background: var(--raise); border: 1px solid var(--line);
  border-radius: 6px; }
.muted { color: var(--muted); }
code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .92em; overflow-wrap: anywhere; }
ul { padding-left: 1.25rem; }
fieldset { border: 1px solid var(--line); border-radius: 6px; margin: 1rem 0; padding: .5rem .75rem; }
legend { padding: 0 .25rem; }
.row { display: flex; align-items: center; gap: .6rem; min-height: 44px; padding: .4rem .6rem;
  border: 1px solid var(--line); border-radius: 6px; margin: .4rem 0; cursor: pointer; }
.row input { width: 1.25rem; height: 1.25rem; margin: 0; accent-color: var(--accent); flex: none; }
.actions { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1rem; }
button, .button { min-height: 44px; min-width: 44px; padding: 0 1.2rem; font: inherit; border-radius: 6px;
  border: 1px solid var(--line); background: var(--raise); color: var(--ink); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }
button.approve, .button { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.alert { padding: .6rem .8rem; border: 1px solid var(--line); border-radius: 6px; background: var(--raise); }
`;

/** The page's body, from the request, the client and the view. */
function bodyOf(client: ClientMetadata, params: AuthorizeParams, mac: string, view: ConsentView): string {
  const name = escapeHtml(client.name || "An AI client");
  const alert = view.message ? `<p class="alert" role="alert">${escapeHtml(view.message)}</p>` : "";
  const heading = `<h1>Allow access to your Canopy computer?</h1>`;
  const intro = `<p class="muted">The client calls itself <strong>${name}</strong>. That is the name the client gives itself; Canopy cannot check it.</p>`;
  const target = `<p class="target">Access goes to <strong>${escapeHtml(redirectHost(params.redirect_uri))}</strong></p>`;
  const oauthLine = `<p class="muted">The computer must allow it too. To let clients only look, run <code>canopy remote mcp oauth read</code> on it.</p>`;
  if (view.hosts.length === 0) {
    return `<main>${heading}${intro}${target}${scopeSection(params)}${noComputerSection(params)}${oauthLine}</main>`;
  }
  const form =
    `<form method="post" action="/oauth/authorize">${hiddenFields(params, mac)}` +
    `${computerSection(params, view.hosts)}` +
    `<div class="actions"><button class="approve" name="decision" value="approve">Allow</button>` +
    `<button name="decision" value="deny">Deny</button></div></form>`;
  return `<main>${heading}${intro}${target}${scopeSection(params)}${alert}${form}${oauthLine}</main>`;
}

/** The consent page: the request, the user's computers, and the signed MAC for the decision. */
export function consentPage(client: ClientMetadata, params: AuthorizeParams, mac: string, view: ConsentView): Response {
  const html = [
    "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    "<title>Authorize Canopy remote</title>",
    '<link rel="stylesheet" href="/look/fonts/fonts.css">',
    `<style>${PAGE_STYLE}</style>`,
    `<body>${bodyOf(client, params, mac, view)}</body></html>`,
  ].join("");
  const headers = applySecurityHeaders(new Headers({ "content-type": "text/html; charset=utf-8", ...NO_STORE }));
  return new Response(html, { status: 200, headers });
}
