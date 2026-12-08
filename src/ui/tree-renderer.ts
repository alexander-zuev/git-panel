import type {
  ChangeKind,
  DiffScope,
  DiffStyle,
  FolderTreeNode,
  GroupByMode,
  RepoStatusPayload,
  SectionFileItem,
  SectionGroup,
  SectionId,
  TreeNode,
  ViewMode,
} from "../domain/git-types.ts";

export type TreeRenderState = {
  readonly status: RepoStatusPayload;
  readonly sections: ReadonlyArray<SectionGroup>;
  readonly view: ViewMode;
  readonly groupBy: GroupByMode;
  readonly diffStyle: DiffStyle;
  readonly scope: DiffScope;
  readonly filterQuery: string;
  readonly activeKey: string | null;
  readonly collapsedSections: ReadonlySet<string>;
  readonly collapsedDirs: ReadonlySet<string>;
  readonly folderRenderLimits: ReadonlyMap<string, number>;
  readonly busy: boolean;
  readonly canUpdateContext: boolean;
  readonly confirmRestoreAll: boolean;
  readonly commitMessage: string;
  readonly amendMode: boolean;
};

export type TreeCallbacks = {
  readonly onChangeScope: (scope: DiffScope, baseBranch: string | null) => void;
  readonly onChangeView: (view: ViewMode) => void;
  readonly onChangeGroupBy: (groupBy: GroupByMode) => void;
  readonly onChangeDiffStyle: (style: DiffStyle) => void;
  readonly onChangeFilter: (query: string) => void;
  readonly onFocusDiff: () => void;
  readonly onToggleSection: (sectionId: SectionId) => void;
  readonly onToggleFolder: (folderId: string) => void;
  readonly onExpandFolderLimit: (folderId: string) => void;
  readonly onToggleAllFolders: (collapse: boolean) => void;
  readonly onSelectFile: (item: SectionFileItem, openSingleTab: boolean) => void;
  readonly onContextMenuFile: (item: SectionFileItem, x: number, y: number) => void;
  readonly onContextMenuFolder: (folder: FolderTreeNode, x: number, y: number) => void;
  readonly onStagePaths: (paths: ReadonlyArray<string>) => void;
  readonly onUnstagePaths: (paths: ReadonlyArray<string>) => void;
  readonly onRestoreAll: () => void;
  readonly onToggleConfirmRestoreAll: (armed: boolean) => void;
  readonly onSendContextToAgent: () => void;
  readonly onChangeCommitMessage: (value: string) => void;
  readonly onToggleAmendMode: (amend: boolean) => void;
  readonly onCommit: (stageAllTracked: boolean) => void;
};

const DEFAULT_FOLDER_CHILDREN_LIMIT = 100;
const DEFAULT_ROOT_CHILDREN_LIMIT = 200;

export function canCommitChanges(
  status: RepoStatusPayload,
  commitMessage: string,
  amendMode: boolean,
  busy: boolean,
): boolean {
  return (
    !busy &&
    (status.hasStaged || status.hasTrackedChanges || amendMode) &&
    (commitMessage.trim().length > 0 || amendMode)
  );
}

const SVG_CHEVRON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6 8 9.5 11.5 6"/></svg>`;
const SVG_FOLDER_CLOSED = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z"/></svg>`;
const SVG_FOLDER_OPEN = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.2 1.4h4.7A1.3 1.3 0 0 1 13.5 5.7V7H4.2a1 1 0 0 0-.96.73L2 11.5v-7Z"/><path d="M2 11.5 3.3 7.7A1 1 0 0 1 4.25 7h9.2a.8.8 0 0 1 .77 1.02l-1.1 3.76A1.5 1.5 0 0 1 11.68 13H3.5A1.5 1.5 0 0 1 2 11.5Z"/></svg>`;
const SVG_SLIDERS = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 4.5h11M2.5 11.5h11"/><circle cx="6" cy="4.5" r="1.7" fill="var(--bg-panel)"/><circle cx="10.5" cy="11.5" r="1.7" fill="var(--bg-panel)"/></svg>`;
const SVG_BRANCH = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6.5" r="1.5"/><path d="M5 5v6M11.5 8c0 2-1.5 3-6.5 3"/></svg>`;

export function statusGlyphSvg(kind: ChangeKind): string {
  switch (kind) {
    case "added":
    case "untracked":
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 5.2v5.6M5.2 8h5.6" stroke-linecap="round"/></svg>`;
    case "deleted":
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.2 8h5.6" stroke-linecap="round"/></svg>`;
    case "renamed":
    case "copied":
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 8h5M8.5 5.8 10.7 8 8.5 10.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "conflicted":
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 5v3.5" stroke-linecap="round"/><circle cx="8" cy="10.8" r="0.8" fill="currentColor" stroke="none"/></svg>`;
    default:
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/></svg>`;
  }
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) {
    el.className = className;
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

function buildDiffStatsEl(added: number, removed: number, binary: boolean): HTMLElement {
  const wrap = createEl("span", "diff-stats");
  if (binary) {
    wrap.appendChild(createEl("span", "stat-bin", "BIN"));
    return wrap;
  }
  if (added > 0 || removed > 0) {
    wrap.appendChild(createEl("span", "stat-add", `+${added}`));
    wrap.appendChild(createEl("span", "stat-del", `-${removed}`));
  }
  return wrap;
}

function createStageCheckbox(
  checkState: "checked" | "unchecked" | "indeterminate",
  ariaLabel: string,
  tooltip: string,
  disabled: boolean,
  onToggle: (shouldStage: boolean) => void,
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.className = "stage-checkbox";
  input.setAttribute("aria-label", ariaLabel);
  input.title = tooltip;
  input.disabled = disabled;
  input.checked = checkState === "checked";
  input.indeterminate = checkState === "indeterminate";

  input.addEventListener("click", (ev) => {
    ev.stopPropagation();
  });
  input.addEventListener("change", (ev) => {
    ev.stopPropagation();
    const shouldStage = checkState !== "checked";
    onToggle(shouldStage);
  });
  return input;
}

function createGuides(depth: number): HTMLElement | null {
  const capped = Math.min(depth, 5);
  if (capped <= 0) {
    return null;
  }
  const wrap = createEl("span", "tree-guides");
  wrap.setAttribute("aria-hidden", "true");
  for (let i = 0; i < capped; i += 1) {
    wrap.appendChild(createEl("span", "tree-guide"));
  }
  return wrap;
}

function renderTreeNodes(
  container: HTMLElement,
  nodes: ReadonlyArray<TreeNode>,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
  listKey: string,
  isRootList = false,
): void {
  const isUncommitted = state.scope === "uncommitted";
  const defaultLimit = isRootList ? DEFAULT_ROOT_CHILDREN_LIMIT : DEFAULT_FOLDER_CHILDREN_LIMIT;
  const limit = state.folderRenderLimits.get(listKey) ?? defaultLimit;
  const visibleSlice = nodes.slice(0, limit);

  for (const node of visibleSlice) {
    if (node._tag === "Folder") {
      renderFolderNode(container, node, state, callbacks, isUncommitted);
    } else {
      renderFileNode(container, node.item, node.depth, state, callbacks, isUncommitted);
    }
  }

  const remaining = nodes.length - visibleSlice.length;
  if (remaining > 0) {
    const moreWrap = createEl("div", "tree-more-row");
    const depth = visibleSlice[0]?.depth ?? (isRootList ? 0 : 1);
    moreWrap.style.setProperty("--indent-level", String(Math.min(depth, 5)));
    const moreBtn = createEl(
      "button",
      "btn btn-ghost",
      `Show more (${remaining.toLocaleString()} remaining)…`,
    );
    moreBtn.type = "button";
    moreBtn.addEventListener("click", () => callbacks.onExpandFolderLimit(listKey));
    moreWrap.appendChild(moreBtn);
    container.appendChild(moreWrap);
  }
}

function renderFolderNode(
  container: HTMLElement,
  folder: FolderTreeNode,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
  isUncommitted: boolean,
): void {
  const collapsed = state.collapsedDirs.has(folder.id);
  const row = createEl("div", "tree-row");
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-expanded", String(!collapsed));
  row.tabIndex = -1;
  row.dataset["nodeId"] = folder.id;
  row.dataset["rowKind"] = "folder";
  row.style.setProperty("--indent-level", String(Math.min(folder.depth, 5)));
  row.title = `${folder.fullPath} (${folder.fileCount.toLocaleString()} files)`;

  const guides = createGuides(folder.depth);
  if (guides) {
    row.appendChild(guides);
  }

  // Zed-style open/closed folder icon (cleaner than chevron + folder double icon).
  const icon = createEl("span", "row-icon");
  icon.style.color = "var(--text-secondary)";
  icon.innerHTML = collapsed ? SVG_FOLDER_CLOSED : SVG_FOLDER_OPEN;
  row.appendChild(icon);

  row.appendChild(createEl("span", "folder-name", folder.name));

  if (collapsed && folder.fileCount > 1) {
    row.appendChild(createEl("span", "folder-count-muted", String(folder.fileCount)));
  }

  if (isUncommitted) {
    const label = folder.checkState === "checked" ? "Unstage Folder" : "Stage Folder";
    row.appendChild(
      createStageCheckbox(
        folder.checkState,
        `${label} ${folder.fullPath}`,
        label,
        state.busy,
        (shouldStage) => {
          if (shouldStage) {
            callbacks.onStagePaths(folder.filePaths);
          } else {
            callbacks.onUnstagePaths(folder.filePaths);
          }
        },
      ),
    );
  }

  row.addEventListener("click", () => callbacks.onToggleFolder(folder.id));
  row.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    callbacks.onContextMenuFolder(folder, ev.clientX, ev.clientY);
  });
  container.appendChild(row);

  if (!collapsed) {
    renderTreeNodes(container, folder.children, state, callbacks, folder.id, false);
  }
}

function renderFileNode(
  container: HTMLElement,
  item: SectionFileItem,
  depth: number,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
  isUncommitted: boolean,
): void {
  const row = createEl("div", "tree-row");
  row.setAttribute("role", "treeitem");
  row.tabIndex = -1;
  row.dataset["fileKey"] = item.key;
  row.dataset["rowKind"] = "file";
  row.dataset["active"] = String(state.activeKey === item.key);
  row.style.setProperty("--indent-level", String(Math.min(depth, 5)));

  const renameSuffix = item.origPath ? ` (from ${item.origPath})` : "";
  row.title = `${item.path}${renameSuffix} [${item.kind}] — Click to open diff, Cmd/Ctrl+click for new tab`;

  const guides = createGuides(depth);
  if (guides) {
    row.appendChild(guides);
  }

  const icon = createEl("span", `row-icon kind-${item.kind}`);
  icon.innerHTML = statusGlyphSvg(item.kind);
  row.appendChild(icon);

  const labelWrap = createEl("span", "file-label-wrap");
  labelWrap.appendChild(createEl("span", "file-name", item.fileName));
  if (state.view === "list" && item.dirPath) {
    labelWrap.appendChild(createEl("span", "file-dir-hint", item.dirPath));
  }
  row.appendChild(labelWrap);

  row.appendChild(buildDiffStatsEl(item.stat.added, item.stat.removed, item.stat.binary));

  if (isUncommitted) {
    const label = item.checkState === "checked" ? "Unstage File" : "Stage File";
    row.appendChild(
      createStageCheckbox(
        item.checkState,
        `${label} ${item.path}`,
        label,
        state.busy,
        (shouldStage) => {
          if (shouldStage) {
            callbacks.onStagePaths([item.path]);
          } else {
            callbacks.onUnstagePaths([item.path]);
          }
        },
      ),
    );
  }

  row.addEventListener("click", (ev) => {
    const openSingleTab = ev.metaKey || ev.ctrlKey;
    callbacks.onSelectFile(item, openSingleTab);
  });
  row.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    callbacks.onContextMenuFile(item, ev.clientX, ev.clientY);
  });
  container.appendChild(row);
}

/**
 * Renders the Zed-style Changes sidebar (header, scope, view/group popover,
 * collapsible sections, compact directory tree, and branch + commit footer).
 */
function attachTreeKeyboardNav(scroll: HTMLElement): void {
  if (scroll.dataset["kbBound"] === "true") {
    return;
  }
  scroll.dataset["kbBound"] = "true";

  scroll.addEventListener("keydown", (ev) => {
    const target = ev.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const row = target.closest<HTMLElement>(".tree-row");
    if (!row) {
      return;
    }
    const rows = [...scroll.querySelectorAll<HTMLElement>(".tree-row")];
    const idx = rows.indexOf(row);
    if (idx === -1) {
      return;
    }

    const focusRow = (next: HTMLElement | undefined): void => {
      if (!next) return;
      row.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
      next.scrollIntoView({ block: "nearest", behavior: "instant" });
    };

    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      focusRow(rows[idx + 1]);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      focusRow(rows[idx - 1]);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      focusRow(rows[0]);
    } else if (ev.key === "End") {
      ev.preventDefault();
      focusRow(rows[rows.length - 1]);
    } else if (ev.key === "ArrowRight") {
      if (row.dataset["rowKind"] === "folder") {
        ev.preventDefault();
        if (row.getAttribute("aria-expanded") === "false") {
          row.click();
        } else {
          focusRow(rows[idx + 1]);
        }
      }
    } else if (ev.key === "ArrowLeft") {
      if (row.dataset["rowKind"] === "folder" && row.getAttribute("aria-expanded") === "true") {
        ev.preventDefault();
        row.click();
      }
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      row.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          metaKey: ev.metaKey,
          ctrlKey: ev.ctrlKey,
        }),
      );
    } else if (ev.key === " ") {
      const cb = row.querySelector<HTMLInputElement>(".stage-checkbox");
      if (cb && !cb.disabled) {
        ev.preventDefault();
        cb.click();
      }
    }
  });
}

function assignRovingTabIndex(scroll: HTMLElement): void {
  const rows = [...scroll.querySelectorAll<HTMLElement>(".tree-row")];
  if (rows.length === 0) {
    return;
  }
  const active = rows.find((r) => r.dataset["active"] === "true") ?? rows[0];
  for (const r of rows) {
    r.tabIndex = r === active ? 0 : -1;
  }
}

export function renderChangesHeader(
  mount: HTMLElement,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
): void {
  const prevFocus = document.activeElement;
  const wasFilterFocused =
    prevFocus instanceof HTMLInputElement && prevFocus.classList.contains("filter-input");
  const filterSelStart = wasFilterFocused ? prevFocus.selectionStart : null;

  mount.innerHTML = "";
  const { status } = state;
  const isUncommitted = state.scope === "uncommitted";

  const header = createEl("div", "panel-header");

  const headerTop = createEl("div", "panel-header-top");
  const titleWrap = createEl("div", "panel-title");
  titleWrap.appendChild(createEl("span", undefined, "Changes"));
  titleWrap.appendChild(createEl("span", "count-pill", status.totalFiles.toLocaleString()));
  headerTop.appendChild(titleWrap);

  if (state.canUpdateContext && status.totalFiles > 0) {
    const attachBtn = createEl("button", "btn btn-ghost", "Attach");
    attachBtn.type = "button";
    attachBtn.title = "Attach current diff summary to your next chat message";
    attachBtn.addEventListener("click", () => callbacks.onSendContextToAgent());
    headerTop.appendChild(attachBtn);
  }
  header.appendChild(headerTop);

  // Scope row (Zed: `Uncommitted v` + `± View Diff +1,040 -725`)
  const scopeRow = createEl("div", "scope-row");
  const scopeSelect = createEl("select", "scope-select");
  scopeSelect.setAttribute("aria-label", "Diff scope");

  const uncommittedOpt = document.createElement("option");
  uncommittedOpt.value = "uncommitted";
  uncommittedOpt.textContent = "Uncommitted";
  uncommittedOpt.selected = state.scope === "uncommitted";
  scopeSelect.appendChild(uncommittedOpt);

  for (const base of status.baseBranches) {
    const opt = document.createElement("option");
    opt.value = `branch:${base}`;
    opt.textContent = `Branch vs ${base}`;
    opt.selected = state.scope === "branch" && status.baseBranch === base;
    scopeSelect.appendChild(opt);
  }

  scopeSelect.addEventListener("change", () => {
    const val = scopeSelect.value;
    if (val === "uncommitted") {
      callbacks.onChangeScope("uncommitted", null);
    } else if (val.startsWith("branch:")) {
      callbacks.onChangeScope("branch", val.slice("branch:".length));
    }
  });
  scopeRow.appendChild(scopeSelect);

  const totalDiffBtn = createEl("button", "total-diff-btn");
  totalDiffBtn.type = "button";
  totalDiffBtn.title = "Focus stacked project diff";
  totalDiffBtn.appendChild(createEl("span", undefined, "± View Diff"));
  totalDiffBtn.appendChild(buildDiffStatsEl(status.totalAdded, status.totalRemoved, false));
  totalDiffBtn.addEventListener("click", () => callbacks.onFocusDiff());
  scopeRow.appendChild(totalDiffBtn);
  header.appendChild(scopeRow);

  // Toolbar row (Sliders popover + Stage All split + quick filter)
  const toolbar = createEl("div", "toolbar-row");

  const optionsBtn = createEl("button", "icon-btn");
  optionsBtn.type = "button";
  optionsBtn.title = "View and grouping options";
  optionsBtn.setAttribute("aria-label", "View and grouping options");
  optionsBtn.setAttribute("popovertarget", "view-options-popover");
  optionsBtn.innerHTML = SVG_SLIDERS;
  toolbar.appendChild(optionsBtn);

  const optionsMenu = createEl("div", "menu-popover");
  optionsMenu.id = "view-options-popover";
  optionsMenu.setAttribute("popover", "auto");

  const addMenuItem = (label: string, checked: boolean, onClick: () => void): void => {
    const item = createEl("button", "menu-item");
    item.type = "button";
    item.appendChild(createEl("span", undefined, label));
    if (checked) {
      item.appendChild(createEl("span", "menu-check", "✓"));
    }
    item.addEventListener("click", () => {
      optionsMenu.hidePopover();
      onClick();
    });
    optionsMenu.appendChild(item);
  };

  optionsMenu.appendChild(createEl("div", "menu-group-label", "View"));
  addMenuItem("List", state.view === "list", () => callbacks.onChangeView("list"));
  addMenuItem("Tree", state.view === "tree", () => callbacks.onChangeView("tree"));

  if (isUncommitted) {
    optionsMenu.appendChild(createEl("div", "menu-sep"));
    optionsMenu.appendChild(createEl("div", "menu-group-label", "Group By"));
    addMenuItem("None", state.groupBy === "none", () => callbacks.onChangeGroupBy("none"));
    addMenuItem("Tracked & Untracked", state.groupBy === "tracked-untracked", () =>
      callbacks.onChangeGroupBy("tracked-untracked"),
    );
    addMenuItem("Staged & Unstaged", state.groupBy === "staged-unstaged", () =>
      callbacks.onChangeGroupBy("staged-unstaged"),
    );
  }

  optionsMenu.appendChild(createEl("div", "menu-sep"));
  optionsMenu.appendChild(createEl("div", "menu-group-label", "Diff Layout"));
  addMenuItem("Unified", state.diffStyle === "unified", () =>
    callbacks.onChangeDiffStyle("unified"),
  );
  addMenuItem("Split", state.diffStyle === "split", () => callbacks.onChangeDiffStyle("split"));

  if (state.view === "tree") {
    optionsMenu.appendChild(createEl("div", "menu-sep"));
    addMenuItem("Collapse All Folders", false, () => callbacks.onToggleAllFolders(true));
    addMenuItem("Expand All Folders", false, () => callbacks.onToggleAllFolders(false));
  }

  toolbar.appendChild(optionsMenu);

  if (isUncommitted) {
    const split = createEl("div", "split-btn");
    const primaryStage = status.hasUnstaged || !status.hasStaged;
    const mainActionBtn = createEl("button", "btn", primaryStage ? "Stage All" : "Unstage All");
    mainActionBtn.type = "button";
    mainActionBtn.disabled = state.busy || status.totalFiles === 0;
    mainActionBtn.addEventListener("click", () => {
      if (primaryStage) {
        callbacks.onStagePaths([]);
      } else {
        callbacks.onUnstagePaths([]);
      }
    });
    split.appendChild(mainActionBtn);

    const dropBtn = createEl("button", "btn");
    dropBtn.type = "button";
    dropBtn.title = "More batch Git actions";
    dropBtn.setAttribute("aria-label", "More batch Git actions");
    dropBtn.setAttribute("popovertarget", "batch-actions-popover");
    dropBtn.innerHTML = SVG_CHEVRON;
    split.appendChild(dropBtn);

    const batchMenu = createEl("div", "menu-popover");
    batchMenu.id = "batch-actions-popover";
    batchMenu.setAttribute("popover", "auto");

    const addBatch = (label: string, disabled: boolean, onClick: () => void, danger = false): void => {
      const btn = createEl("button", danger ? "menu-item menu-item-danger" : "menu-item", label);
      btn.type = "button";
      btn.disabled = disabled;
      btn.addEventListener("click", () => {
        batchMenu.hidePopover();
        onClick();
      });
      batchMenu.appendChild(btn);
    };

    addBatch("Stage All Changes", !status.hasUnstaged, () => callbacks.onStagePaths([]));
    addBatch("Unstage All Changes", !status.hasStaged, () => callbacks.onUnstagePaths([]));
    batchMenu.appendChild(createEl("div", "menu-sep"));
    addBatch(
      "Restore All Tracked Changes…",
      !status.hasTrackedChanges,
      () => callbacks.onToggleConfirmRestoreAll(true),
      true,
    );

    toolbar.appendChild(split);
    toolbar.appendChild(batchMenu);
  }

  const filterInput = createEl("input", "filter-input");
  filterInput.type = "search";
  filterInput.placeholder = "Filter files…";
  filterInput.value = state.filterQuery;
  filterInput.setAttribute("aria-label", "Filter changed files");
  filterInput.addEventListener("input", () => callbacks.onChangeFilter(filterInput.value));
  toolbar.appendChild(filterInput);

  header.appendChild(toolbar);

  if (state.confirmRestoreAll) {
    const confirmBar = createEl("div", "status-banner");
    confirmBar.appendChild(createEl("span", undefined, "Discard all tracked working-tree edits?"));
    const actions = createEl("div", "diff-card-actions");
    const yesBtn = createEl("button", "btn btn-danger", "Restore");
    yesBtn.type = "button";
    yesBtn.addEventListener("click", () => callbacks.onRestoreAll());
    const cancelBtn = createEl("button", "btn", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => callbacks.onToggleConfirmRestoreAll(false));
    actions.append(yesBtn, cancelBtn);
    confirmBar.appendChild(actions);
    header.appendChild(confirmBar);
  }

  mount.appendChild(header);

  if (wasFilterFocused) {
    filterInput.focus();
    if (filterSelStart !== null) {
      filterInput.setSelectionRange(filterSelStart, filterSelStart);
    }
  }
}

export function renderChangesTree(
  scroll: HTMLElement,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
): void {
  const prevScrollTop = scroll.scrollTop;
  const focusedEl = document.activeElement;
  const focusedRow =
    focusedEl instanceof HTMLElement && scroll.contains(focusedEl)
      ? focusedEl.closest<HTMLElement>(".tree-row")
      : null;
  const focusedFileKey = focusedRow?.dataset["fileKey"] ?? null;
  const focusedNodeId = focusedRow?.dataset["nodeId"] ?? null;

  attachTreeKeyboardNav(scroll);
  scroll.innerHTML = "";

  const { status } = state;
  const isUncommitted = state.scope === "uncommitted";

  if (status.totalFiles === 0 && state.groupBy !== "staged-unstaged") {
    const empty = createEl("div", "empty-pane");
    empty.appendChild(
      createEl(
        "div",
        undefined,
        state.scope === "branch"
          ? `No differences vs ${status.baseBranch ?? "base branch"}`
          : "Working tree clean",
      ),
    );
    scroll.appendChild(empty);
  } else {
    for (const section of state.sections) {
      const block = createEl("div", "section-block");
      block.dataset["sectionId"] = section.id;
      const collapsed = state.collapsedSections.has(section.id);

      if (state.groupBy !== "none" || state.scope === "branch") {
        const secHeader = createEl("div", "section-header");
        secHeader.setAttribute("role", "button");
        secHeader.setAttribute("aria-expanded", String(!collapsed));

        const chev = createEl("span", "chevron");
        chev.dataset["collapsed"] = String(collapsed);
        chev.innerHTML = SVG_CHEVRON;
        secHeader.appendChild(chev);

        secHeader.appendChild(createEl("span", "section-label", section.label));

        if (section.fileCount > 0) {
          secHeader.appendChild(createEl("span", "count-pill", section.fileCount.toLocaleString()));
        }

        if (isUncommitted && section.fileCount > 0) {
          const tip = section.checkState === "checked" ? `Unstage ${section.label}` : `Stage ${section.label}`;
          secHeader.appendChild(
            createStageCheckbox(
              section.checkState,
              `${tip} changes`,
              tip,
              state.busy,
              (shouldStage) => {
                if (shouldStage) {
                  callbacks.onStagePaths(section.filePaths);
                } else {
                  callbacks.onUnstagePaths(section.filePaths);
                }
              },
            ),
          );
        }

        secHeader.addEventListener("click", () => callbacks.onToggleSection(section.id));
        block.appendChild(secHeader);
      }

      const body = createEl("div", "section-body");
      body.dataset["collapsed"] = String(collapsed);
      if (!collapsed) {
        if (section.nodes.length === 0) {
          body.appendChild(createEl("div", "section-empty", section.emptyLabel));
        } else {
          renderTreeNodes(body, section.nodes, state, callbacks, `section:${section.id}`, true);
        }
      }
      block.appendChild(body);
      scroll.appendChild(block);
    }
  }

  assignRovingTabIndex(scroll);
  scroll.scrollTop = prevScrollTop;

  if (focusedFileKey) {
    const next = scroll.querySelector<HTMLElement>(
      `.tree-row[data-file-key="${CSS.escape(focusedFileKey)}"]`,
    );
    if (next) {
      next.tabIndex = 0;
      next.focus();
    }
  } else if (focusedNodeId) {
    const next = scroll.querySelector<HTMLElement>(
      `.tree-row[data-node-id="${CSS.escape(focusedNodeId)}"]`,
    );
    if (next) {
      next.tabIndex = 0;
      next.focus();
    }
  }
}

export function renderChangesFooter(
  mount: HTMLElement,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
): void {
  const prevFocus = document.activeElement;
  const wasTextareaFocused =
    prevFocus instanceof HTMLTextAreaElement && prevFocus.classList.contains("commit-textarea");
  const selStart = wasTextareaFocused ? prevFocus.selectionStart : null;
  const selEnd = wasTextareaFocused ? prevFocus.selectionEnd : null;

  mount.innerHTML = "";
  const { status } = state;
  const isUncommitted = state.scope === "uncommitted";

  const footer = createEl("div", "commit-footer");

  const branchRow = createEl("div", "branch-row");
  const branchWrap = createEl("div", "branch-pill");
  const branchIcon = createEl("span", "row-icon");
  branchIcon.innerHTML = SVG_BRANCH;
  branchWrap.appendChild(branchIcon);
  branchWrap.appendChild(createEl("span", "branch-name", status.branch.head));

  if (status.branch.mergeState) {
    branchWrap.appendChild(createEl("span", "branch-badge branch-badge-warn", status.branch.mergeState));
  }
  if (status.branch.ahead > 0 || status.branch.behind > 0) {
    const ab = [
      status.branch.ahead > 0 ? `↑${status.branch.ahead}` : "",
      status.branch.behind > 0 ? `↓${status.branch.behind}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    branchWrap.appendChild(createEl("span", "branch-badge", ab));
  }
  branchRow.appendChild(branchWrap);
  footer.appendChild(branchRow);

  if (isUncommitted) {
    const commitBox = createEl("div", "commit-box");
    const textarea = createEl("textarea", "commit-textarea");
    textarea.placeholder = state.amendMode ? "Amend commit message…" : "Commit message… (⌘Enter)";
    textarea.value = state.commitMessage;
    textarea.setAttribute("aria-label", "Commit message");
    textarea.addEventListener("input", () => callbacks.onChangeCommitMessage(textarea.value));
    textarea.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
        ev.preventDefault();
        if (canCommitChanges(status, textarea.value, state.amendMode, state.busy)) {
          callbacks.onCommit(!status.hasStaged && status.hasTrackedChanges);
        }
      }
    });
    commitBox.appendChild(textarea);

    const commitRow = createEl("div", "commit-actions-row");
    const amendToggle = createEl(
      "button",
      state.amendMode ? "btn btn-primary" : "btn btn-ghost",
      "Amend",
    );
    amendToggle.type = "button";
    amendToggle.disabled = status.branch.unborn;
    amendToggle.addEventListener("click", () => callbacks.onToggleAmendMode(!state.amendMode));
    commitRow.appendChild(amendToggle);

    const useTrackedFallback = !status.hasStaged && status.hasTrackedChanges;
    const commitLabel = state.amendMode
      ? useTrackedFallback
        ? "Amend Tracked"
        : "Amend"
      : useTrackedFallback
        ? "Commit Tracked"
        : "Commit";

    const commitBtn = createEl("button", "btn btn-primary", commitLabel);
    commitBtn.type = "button";
    commitBtn.disabled = !canCommitChanges(status, state.commitMessage, state.amendMode, state.busy);
    commitBtn.addEventListener("click", () => callbacks.onCommit(useTrackedFallback));
    commitRow.appendChild(commitBtn);

    commitBox.appendChild(commitRow);
    footer.appendChild(commitBox);

    if (state.amendMode) {
      const amendBar = createEl("div", "amend-banner");
      amendBar.appendChild(createEl("span", undefined, "This will update your most recent commit."));
      const cancelBtn = createEl("button", "btn btn-ghost", "Cancel");
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => callbacks.onToggleAmendMode(false));
      amendBar.appendChild(cancelBtn);
      footer.appendChild(amendBar);
    }

    mount.appendChild(footer);

    if (wasTextareaFocused) {
      textarea.focus();
      if (selStart !== null && selEnd !== null) {
        textarea.setSelectionRange(selStart, selEnd);
      }
    }
    return;
  }

  mount.appendChild(footer);
}

/**
 * Ensures the Changes sidebar's persistent 3-part layout (header, tree-scroll, footer)
 * exists and updates all three regions cleanly.
 */
export function renderChangesPane(
  mount: HTMLElement,
  state: TreeRenderState,
  callbacks: TreeCallbacks,
): {
  readonly headerSlot: HTMLElement;
  readonly treeScroll: HTMLElement;
  readonly footerSlot: HTMLElement;
} {
  let headerSlot = mount.querySelector<HTMLElement>(":scope > .panel-header-slot");
  let treeScroll = mount.querySelector<HTMLElement>(":scope > .tree-scroll");
  let footerSlot = mount.querySelector<HTMLElement>(":scope > .commit-footer-slot");

  if (!headerSlot || !treeScroll || !footerSlot) {
    mount.innerHTML = "";
    headerSlot = createEl("div", "panel-header-slot");
    treeScroll = createEl("div", "tree-scroll");
    treeScroll.setAttribute("role", "tree");
    footerSlot = createEl("div", "commit-footer-slot");
    mount.append(headerSlot, treeScroll, footerSlot);
  }

  renderChangesHeader(headerSlot, state, callbacks);
  renderChangesTree(treeScroll, state, callbacks);
  renderChangesFooter(footerSlot, state, callbacks);

  return { headerSlot, treeScroll, footerSlot };
}
