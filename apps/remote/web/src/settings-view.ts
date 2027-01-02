// SPDX-License-Identifier: Apache-2.0
// The settings view: the connected computer's notifications, name and
// state, how long the sign-in lasts, the app version, and the install
// entry while the app is not installed. Pure markup from the model the
// settings route passes in: no fetch, so it works offline with what the
// browser already knows. Sign out stays in the account menu; Forget this
// device lives here, not in the menu.

import "./settings-layout.css";
import { shortBuildId } from "./app-update.js";
import { icon } from "./icons-dom.js";
import { presenceText, REMOTE_APP_VERSION } from "./host-status.js";
import type { HostPresence } from "./host-status.js";
import { renderAiChatsSection } from "./ai-chats-section.js";
import { renderPushKinds } from "./push-kinds-view.js";
import { renderPushRow } from "./push-view.js";
import type { PushRowModel } from "./push-view.js";
import { esc } from "./sheet.js";

/** What the install section shows: nothing, the button, the steps, or the installed line. */
export type InstallMode = "none" | "button" | "steps" | "installed";

/** What the settings view paints, decided by the settings route. */
export interface SettingsModel {
  login: string | null;
  /** The connected computer's label, or its id when unlabelled. */
  hostName: string;
  presence: HostPresence;
  /** The notifications row; null hides it (no host push feature). */
  push: PushRowModel | null;
  /** True on the computer layout: neutral main, copy fields, Keyboard. */
  desktop?: boolean;
  /** The Keyboard section's markup, painted only with the computer chunk. */
  keyboardHtml?: string;
  /** True while the page runs as the installed app: the TUI's own keys. */
  installed?: boolean;
  /** True while the browser can install the app and it is not installed. */
  canInstall: boolean;
  /** The install section's mode; defaults to the button when canInstall, else none. */
  installMode?: InstallMode;
  /** The app version shown at the foot. */
  version?: string;
  /** The running build id shown beside the version (shortened to 7 chars). */
  buildId?: string;
  /** True when the connected computer announced its MCP tokens: shows the AI-chats section. */
  aiChats?: boolean;
}

function pushHtml(push: PushRowModel | null, desktop: boolean): string {
  if (push === null) {
    return "";
  }
  return renderPushRow(push, desktop) + (push.kinds ? renderPushKinds(push.kinds) : "");
}

function accountLine(login: string | null): string {
  return login === null ? "Signed out" : "Signed in · sign-in lasts 30 days";
}

const INSTALL_STEPS_TEXT =
  "Open this page in your full browser from its menu, then tap Install app or Add to Home screen.";
const INSTALLED_TEXT = "Canopy is installed. Open it from its icon on your home screen.";

function installHtml(mode: InstallMode): string {
  if (mode === "none") {
    return "";
  }
  const open = `<section class="settings-section settings-install" aria-label="Install"><h3>Install</h3>`;
  if (mode === "button") {
    return `${open}<p><button type="button" id="settings-install">Install app</button></p></section>`;
  }
  const text = mode === "steps" ? INSTALL_STEPS_TEXT : INSTALLED_TEXT;
  return `${open}<p>${esc(text)}</p></section>`;
}

/** The row that shows the swipe tutorial again on the next session open. */
function tutorialHtml(): string {
  return (
    `<section class="settings-section settings-tutorial" aria-label="Swipe tip">` +
    `<h3>Swipe tip</h3>` +
    `<p><button type="button" id="settings-swipe-tip">Show the swipe tip again</button></p>` +
    `<p role="status" id="settings-swipe-tip-status"></p>` +
    `</section>`
  );
}

/** The settings view's markup: the back control, then the sections. */
export function renderSettings(model: SettingsModel): string {
  const name = model.hostName === "" ? "No computer" : model.hostName;
  const desktop = model.desktop === true;
  const forgetLabel = desktop ? "Forget this browser" : "Forget this device";
  return (
    `<section class="settings" id="settings-view" aria-labelledby="settings-title">` +
    `<div class="settings-head">` +
    `<button type="button" id="settings-back" class="settings-back" aria-label="Back to sessions">` +
    `${icon("chevronLeft")}<span>Back</span></button>` +
    `<h2 id="settings-title" tabindex="-1">Settings</h2>` +
    `</div>` +
    `<section class="settings-section" aria-label="Notifications">${pushHtml(model.push, desktop)}</section>` +
    renderAiChatsSection(desktop ? true : model.aiChats === true, desktop) +
    (desktop ? "" : tutorialHtml()) +
    (desktop ? `<div id="settings-keyboard-host">${model.keyboardHtml ?? ""}</div>` : "") +
    `<section class="settings-section settings-computer" aria-label="Computer">` +
    `<h3>Computer</h3>` +
    `<p class="settings-name">${esc(name)}</p>` +
    `<p class="settings-state" data-presence="${esc(model.presence)}">${esc(presenceText(model.presence))}</p>` +
    `</section>` +
    `<section class="settings-section settings-account" aria-label="Account">` +
    `<p class="settings-signin">${esc(accountLine(model.login))}</p>` +
    `<p><button type="button" id="settings-forget"><span>${esc(forgetLabel)}</span></button></p>` +
    `<p class="signout-error" id="signout-error-settings" role="alert"></p>` +
    `</section>` +
    installHtml(model.installMode ?? (model.canInstall ? "button" : "none")) +
    `<p class="settings-version">Remote app v${esc(model.version ?? REMOTE_APP_VERSION)} (${esc(shortBuildId(model.buildId))})</p>` +
    `</section>`
  );
}
