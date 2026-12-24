// SPDX-License-Identifier: Apache-2.0
// The two Files entry points the shell exposes to the notification centre and
// the push tap: a session's Files pane, or the home's Files tab.

export interface FilesNavDeps {
  sessionPane: { setPane(pane: "files"): void };
  goHome: () => void;
  graphRoute: { selectHomeTab(tab: "files"): void };
}

export function filesNavigation(deps: FilesNavDeps): { showFilesPane(): void; showHomeFiles(): void } {
  return {
    showFilesPane: () => deps.sessionPane.setPane("files"),
    showHomeFiles: () => {
      deps.goHome();
      deps.graphRoute.selectHomeTab("files");
    },
  };
}
