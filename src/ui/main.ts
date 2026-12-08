import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import { buildSections, flattenVisibleNodes } from "../domain/file-tree.ts";
import { formatRelativeRecency, groupAndSortRepos } from "../domain/repo-sort.ts";
import {
  DEFAULT_PREFS,
  type DiffScope,
  type DiffStyle,
  type FileDiff,
  type FolderTreeNode,
  type GroupByMode,
  type ProjectDiffsResponse,
  type RepoDescriptor,
  type RepoStatusPayload,
  type SectionFileItem,
  type SectionGroup,
  type SectionId,
  type UiPrefs,
  type ViewMode,
} from "../domain/git-types.ts";
import {
  populateDiffCardBody,
  renderDiffPane,
  type DiffCallbacks,
  type DiffTab,
} from "./diff-renderer.ts";
import {
  pickRandomLoadingEntry,
  renderLoadingScreen,
  type LoadingEntry,
} from "./loading-screen.ts";
import {
  canCommitChanges,
  renderChangesFooter,
  renderChangesHeader,
  renderChangesTree,
  type TreeCallbacks,
  type TreeRenderState,
} from "./tree-renderer.ts";

type BootstrapPayload = {
  readonly repos: ReadonlyArray<RepoDescriptor>;
  readonly activeRepo: string | null;
  readonly prefs: UiPrefs;
  readonly status: RepoStatusPayload | null;
};

type ContextMenuState =
  | { readonly kind: "file"; readonly item: SectionFileItem; readonly x: number; readonly y: number }
  | { readonly kind: "folder"; readonly folder: FolderTreeNode; readonly x: number; readonly y: number };

type PinnedFileTab = Extract<DiffTab, { readonly kind: "file" }> & {
  readonly pinned: boolean;
};

type ShellDom = {
  readonly root: HTMLElement;
  readonly repoBarSlot: HTMLElement;
  readonly bannerSlot: HTMLElement;
  readonly loadingSlot: HTMLElement;
  readonly narrowTabsSlot: HTMLElement;
  readonly workspaceEl: HTMLElement;
  readonly diffPaneEl: HTMLElement;
  readonly resizerEl: HTMLElement;
  readonly changesPaneEl: HTMLElement;
  readonly headerSlot: HTMLElement;
  readonly treeScrollEl: HTMLElement;
  readonly footerSlot: HTMLElement;
  readonly overlaySlot: HTMLElement;
};

type ClientState = {
  repos: ReadonlyArray<RepoDescriptor>;
  activeRepo: string | null;
  status: RepoStatusPayload | null;
  diffs: ReadonlyArray<FileDiff>;
  totalDiffFiles: number;
  omittedFiles: number;
  view: ViewMode;
  groupBy: GroupByMode;
  diffStyle: DiffStyle;
  scope: DiffScope;
  baseBranch: string | null;
  activeDiffTabId: string;
  pinnedFileTabs: Array<PinnedFileTab>;
  filterQuery: string;
  repoSearchQuery: string;
  showActiveRepos: boolean;
  showInactiveRepos: boolean;
  activeKey: string | null;
  focusedHunkId: string | null;
  collapsedSections: Set<string>;
  collapsedDirs: Set<string>;
  autoCollapsedInitialized: Set<string>;
  folderRenderLimits: Map<string, number>;
  collapsedDiffKeys: Set<string>;
  narrowTab: "changes" | "diff";
  splitNarrow: boolean;
  sidebarWidthPx: number;
  busy: boolean;
  hydratingRepos: boolean;
  loadingEntry: LoadingEntry;
  loadingDiffs: boolean;
  loadingFullKey: string | null;
  confirmRestoreAll: boolean;
  confirmRestoreKey: string | null;
  confirmDiscardHunkId: string | null;
  commitMessage: string;
  commitDrafts: Record<string, string>;
  amendMode: boolean;
  errorMessage: string | null;
  canUpdateContext: boolean;
  contextMenu: ContextMenuState | null;
  lastFingerprint: string | null;
};

const AUTO_COLLAPSE_FOLDER_THRESHOLD = 50;
const AUTO_POLL_MS = 3500;
const DRAFT_SAVE_DEBOUNCE_MS = 400;

const app = new App({ name: "Git Panel", version: "1.0.0" }, {});

const state: ClientState = {
  repos: [],
  activeRepo: null,
  status: null,
  diffs: [],
  totalDiffFiles: 0,
  omittedFiles: 0,
  view: DEFAULT_PREFS.view,
  groupBy: DEFAULT_PREFS.groupBy,
  diffStyle: DEFAULT_PREFS.diffStyle,
  scope: DEFAULT_PREFS.scope,
  baseBranch: DEFAULT_PREFS.baseBranch,
  activeDiffTabId: "uncommitted",
  pinnedFileTabs: [],
  filterQuery: "",
  repoSearchQuery: "",
  showActiveRepos: true,
  showInactiveRepos: false,
  activeKey: null,
  focusedHunkId: null,
  collapsedSections: new Set(),
  collapsedDirs: new Set(),
  autoCollapsedInitialized: new Set(),
  folderRenderLimits: new Map(),
  collapsedDiffKeys: new Set(),
  narrowTab: "changes",
  splitNarrow: false,
  sidebarWidthPx: 340,
  busy: false,
  hydratingRepos: true,
  loadingEntry: pickRandomLoadingEntry(),
  loadingDiffs: false,
  loadingFullKey: null,
  confirmRestoreAll: false,
  confirmRestoreKey: null,
  confirmDiscardHunkId: null,
  commitMessage: "",
  commitDrafts: {},
  amendMode: false,
  errorMessage: null,
  canUpdateContext: false,
  contextMenu: null,
  lastFingerprint: null,
};

let shellDom: ShellDom | null = null;
let diffScrollEl: HTMLElement | null = null;
let scrollObserver: IntersectionObserver | null = null;
let suppressScrollSyncUntil = 0;
let refreshSeq = 0;
let draftSaveTimer: number | null = null;
let refreshOpenRepoPopoverList: (() => void) | null = null;

function basenameOf(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function extractStructured<T>(result: {
  readonly structuredContent?: unknown;
  readonly isError?: boolean | undefined;
  readonly content?:
    | ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>
    | undefined;
}): T {
  if (result.isError) {
    const msg =
      result.content?.find((c) => c.type === "text" && c.text)?.text ?? "Tool call failed";
    throw new Error(msg);
  }
  if (result.structuredContent === undefined) {
    throw new Error("Empty tool response");
  }
  // SAFETY: Server tools return JSON structuredContent matching each tool's declared contract.
  return result.structuredContent as T;
}

async function callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  return extractStructured<T>(res);
}

function applyPrefs(prefs: UiPrefs): void {
  state.view = prefs.view;
  state.groupBy = prefs.groupBy;
  state.diffStyle = prefs.diffStyle;
  state.scope = prefs.scope;
  state.baseBranch = prefs.baseBranch;
  state.collapsedSections = new Set(prefs.collapsedSections);
  state.collapsedDirs = new Set(prefs.collapsedDirs);
  state.commitDrafts = { ...prefs.commitDrafts };
  state.activeDiffTabId = prefs.scope === "branch" ? "branch" : "uncommitted";
}

function loadDraftForRepo(repoPath: string | null): void {
  state.commitMessage = repoPath ? (state.commitDrafts[repoPath] ?? "") : "";
}

function schedulePersistDrafts(): void {
  if (draftSaveTimer !== null) {
    window.clearTimeout(draftSaveTimer);
  }
  draftSaveTimer = window.setTimeout(() => {
    draftSaveTimer = null;
    void persistPrefs();
  }, DRAFT_SAVE_DEBOUNCE_MS);
}

async function persistPrefs(): Promise<void> {
  try {
    await callTool("app_save_prefs", {
      view: state.view,
      groupBy: state.groupBy,
      diffStyle: state.diffStyle,
      scope: state.scope,
      activeRepo: state.activeRepo,
      baseBranch: state.baseBranch,
      collapsedSections: [...state.collapsedSections],
      collapsedDirs: [...state.collapsedDirs],
      commitDrafts: state.commitDrafts,
    });
  } catch {
    // Non-fatal: UI still operates with in-memory prefs.
  }
}

function ensureShellDom(): ShellDom | null {
  const root = document.getElementById("app");
  if (!root) {
    return null;
  }
  if (shellDom && shellDom.root === root) {
    return shellDom;
  }

  root.innerHTML = "";

  const repoBarSlot = document.createElement("div");
  repoBarSlot.className = "repo-bar-slot";

  const bannerSlot = document.createElement("div");
  bannerSlot.className = "banner-slot";

  const loadingSlot = document.createElement("div");
  loadingSlot.className = "loading-slot";

  const narrowTabsSlot = document.createElement("div");
  narrowTabsSlot.className = "narrow-tabs-slot";

  const workspaceEl = document.createElement("div");
  workspaceEl.className = "workspace";
  workspaceEl.hidden = true;

  const diffPaneEl = document.createElement("main");
  diffPaneEl.className = "diff-pane";

  const resizerEl = document.createElement("div");
  resizerEl.className = "pane-resizer";
  resizerEl.setAttribute("role", "separator");
  resizerEl.setAttribute("aria-orientation", "vertical");
  resizerEl.title = "Drag to resize Git panel";

  const changesPaneEl = document.createElement("aside");
  changesPaneEl.className = "changes-pane";
  changesPaneEl.style.setProperty("--sidebar-width", `${state.sidebarWidthPx}px`);

  const headerSlot = document.createElement("div");
  headerSlot.className = "panel-header-slot";

  const treeScrollEl = document.createElement("div");
  treeScrollEl.className = "tree-scroll";
  treeScrollEl.setAttribute("role", "tree");

  const footerSlot = document.createElement("div");
  footerSlot.className = "commit-footer-slot";

  changesPaneEl.append(headerSlot, treeScrollEl, footerSlot);
  attachResizerBehavior(resizerEl, changesPaneEl);
  workspaceEl.append(diffPaneEl, resizerEl, changesPaneEl);

  const overlaySlot = document.createElement("div");
  overlaySlot.className = "overlay-slot";

  root.append(repoBarSlot, bannerSlot, loadingSlot, narrowTabsSlot, workspaceEl, overlaySlot);

  shellDom = {
    root,
    repoBarSlot,
    bannerSlot,
    loadingSlot,
    narrowTabsSlot,
    workspaceEl,
    diffPaneEl,
    resizerEl,
    changesPaneEl,
    headerSlot,
    treeScrollEl,
    footerSlot,
    overlaySlot,
  };
  return shellDom;
}

function filteredEntries() {
  if (!state.status) {
    return [];
  }
  const q = state.filterQuery.trim().toLowerCase();
  if (!q) {
    return state.status.entries;
  }
  return state.status.entries.filter(
    (entry) =>
      entry.path.toLowerCase().includes(q) ||
      (entry.origPath !== null && entry.origPath.toLowerCase().includes(q)),
  );
}

function computeSections(): ReadonlyArray<SectionGroup> {
  const effectiveGroupBy: GroupByMode = state.scope === "branch" ? "none" : state.groupBy;
  const sections = buildSections(filteredEntries(), {
    groupBy: effectiveGroupBy,
    view: state.view,
  });

  // Auto-collapse massive folders (like 7k-file untracked directories) once per repo load.
  const repoKey = state.activeRepo ?? "";
  if (repoKey && !state.autoCollapsedInitialized.has(repoKey)) {
    state.autoCollapsedInitialized.add(repoKey);
    for (const sec of sections) {
      for (const node of flattenVisibleNodes(sec.nodes, new Set())) {
        if (node._tag === "Folder" && node.fileCount > AUTO_COLLAPSE_FOLDER_THRESHOLD) {
          state.collapsedDirs.add(node.id);
        }
      }
    }
  }
  return sections;
}

function buildDiffTabs(): ReadonlyArray<DiffTab> {
  const baseTabs: DiffTab[] =
    state.scope === "branch"
      ? [{ kind: "branch", id: "branch", label: `Branch vs ${state.status?.baseBranch ?? "base"}` }]
      : [
          { kind: "uncommitted", id: "uncommitted", label: "Uncommitted Changes" },
          { kind: "unstaged", id: "unstaged", label: "Unstaged Changes" },
          { kind: "staged", id: "staged", label: "Staged Changes" },
        ];
  return [...baseTabs, ...state.pinnedFileTabs];
}

function filterAndOrderDiffs(
  diffs: ReadonlyArray<FileDiff>,
  sections: ReadonlyArray<SectionGroup>,
  tabs: ReadonlyArray<DiffTab>,
): ReadonlyArray<FileDiff> {
  const activeTab = tabs.find((t) => t.id === state.activeDiffTabId) ?? tabs[0];
  if (!activeTab) {
    return diffs;
  }

  if (activeTab.kind === "file") {
    const exact = diffs.filter((d) => d.path === activeTab.path && d.section === activeTab.section);
    if (exact.length > 0) {
      return exact;
    }
    return diffs.filter((d) => d.path === activeTab.path);
  }

  const byKey = new Map<string, FileDiff>();
  const byPath = new Map<string, FileDiff[]>();
  for (const d of diffs) {
    if (activeTab.kind === "staged" && d.section !== "staged") {
      continue;
    }
    if (activeTab.kind === "unstaged" && d.section !== "unstaged") {
      continue;
    }
    byKey.set(d.key, d);
    const list = byPath.get(d.path) ?? [];
    list.push(d);
    byPath.set(d.path, list);
  }

  const ordered: FileDiff[] = [];
  const emitted = new Set<string>();

  for (const sec of sections) {
    const visible = flattenVisibleNodes(sec.nodes, new Set());
    for (const node of visible) {
      if (node._tag !== "File") {
        continue;
      }
      const item = node.item;
      if (state.scope === "branch") {
        const branchDiff = byKey.get(`branch:${item.path}`);
        if (branchDiff && !emitted.has(branchDiff.key)) {
          ordered.push(branchDiff);
          emitted.add(branchDiff.key);
        }
      } else if (item.section === "staged" || item.section === "unstaged") {
        const exact = byKey.get(`${item.section}:${item.path}`);
        if (exact && !emitted.has(exact.key)) {
          ordered.push(exact);
          emitted.add(exact.key);
        }
      } else {
        const candidates = byPath.get(item.path) ?? [];
        for (const d of candidates) {
          if (!emitted.has(d.key)) {
            ordered.push(d);
            emitted.add(d.key);
          }
        }
      }
    }
  }

  return ordered;
}

function scrollToDiffForItem(item: SectionFileItem): void {
  if (!diffScrollEl) {
    return;
  }
  const preferredKey =
    state.scope === "branch"
      ? `branch:${item.path}`
      : item.section === "staged" || item.section === "unstaged"
        ? `${item.section}:${item.path}`
        : null;

  let target: HTMLElement | null = null;
  if (preferredKey) {
    target = diffScrollEl.querySelector<HTMLElement>(
      `.diff-card[data-diff-key="${CSS.escape(preferredKey)}"]`,
    );
  }
  if (!target) {
    target = diffScrollEl.querySelector<HTMLElement>(
      `.diff-card[data-file-path="${CSS.escape(item.path)}"]`,
    );
  }
  if (target) {
    suppressScrollSyncUntil = Date.now() + 600;
    target.scrollIntoView({ block: "start", behavior: "instant" });
  }
}

function navigateHunk(delta: -1 | 1): void {
  if (!diffScrollEl) {
    return;
  }
  const hunkEls = [...diffScrollEl.querySelectorAll<HTMLElement>(".hunk-header[data-hunk-id]")];
  if (hunkEls.length === 0) {
    return;
  }
  const currentIdx = state.focusedHunkId
    ? hunkEls.findIndex((h) => h.dataset["hunkId"] === state.focusedHunkId)
    : -1;
  const nextIdx =
    currentIdx === -1
      ? delta > 0
        ? 0
        : hunkEls.length - 1
      : (currentIdx + delta + hunkEls.length) % hunkEls.length;
  const nextEl = hunkEls[nextIdx];
  if (!nextEl) {
    return;
  }
  state.focusedHunkId = nextEl.dataset["hunkId"] ?? null;
  for (const h of hunkEls) {
    h.dataset["focusedHunk"] = String(h === nextEl);
  }
  suppressScrollSyncUntil = Date.now() + 500;
  // Keyboard/toolbar hunk navigation jumps immediately without animated lag.
  nextEl.scrollIntoView({ block: "center", behavior: "instant" });
}

function updateActiveRowHighlight(): void {
  if (!shellDom) {
    return;
  }
  const rows = shellDom.treeScrollEl.querySelectorAll<HTMLElement>(".tree-row[data-file-key]");
  for (const row of rows) {
    row.dataset["active"] = String(row.dataset["fileKey"] === state.activeKey);
  }
}

function setupScrollSync(scrollContainer: HTMLElement): void {
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }
  const cards = scrollContainer.querySelectorAll<HTMLElement>(".diff-card");
  if (cards.length === 0) {
    return;
  }
  scrollObserver = new IntersectionObserver(
    (entries) => {
      if (Date.now() < suppressScrollSyncUntil) {
        return;
      }
      const visible = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      const topCard = visible[0]?.target;
      if (!(topCard instanceof HTMLElement)) {
        return;
      }
      const diffKey = topCard.dataset["diffKey"];
      const filePath = topCard.dataset["filePath"];
      if (!diffKey || !filePath) {
        return;
      }
      const nextActive =
        state.scope === "uncommitted" && state.groupBy === "staged-unstaged"
          ? diffKey
          : state.groupBy === "tracked-untracked"
            ? `${state.status?.entries.find((e) => e.path === filePath)?.tracked ? "tracked" : "untracked"}:${filePath}`
            : `all:${filePath}`;
      if (state.activeKey !== nextActive) {
        state.activeKey = nextActive;
        updateActiveRowHighlight();
      }
    },
    { root: scrollContainer, rootMargin: "0px 0px -75% 0px", threshold: 0.01 },
  );

  for (const card of cards) {
    scrollObserver.observe(card);
  }
}

async function ensureFileDiffLoaded(path: string, section: "staged" | "unstaged" | "branch"): Promise<void> {
  if (!state.activeRepo) {
    return;
  }
  const expectedKey = `${section}:${path}`;
  if (state.diffs.some((d) => d.key === expectedKey)) {
    return;
  }
  try {
    const res = await callTool<ProjectDiffsResponse>("app_get_diff", {
      repoPath: state.activeRepo,
      scope: state.scope,
      baseBranch: state.baseBranch,
      section: state.scope === "branch" ? "branch" : section,
      paths: [path],
      maxLinesPerFile: 400,
    });
    if (res.diffs.length > 0) {
      const existingKeys = new Set(state.diffs.map((d) => d.key));
      const additions = res.diffs.filter((d) => !existingKeys.has(d.key));
      if (additions.length > 0) {
        state.diffs = [...state.diffs, ...additions];
      }
    }
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
    renderBanner();
  }
}

async function loadDiffsOnly(repoPath: string): Promise<void> {
  state.loadingDiffs = true;
  renderDiffRegion({ preserveScroll: true });
  try {
    const diffRes = await callTool<ProjectDiffsResponse>("app_get_diff", {
      repoPath,
      scope: state.scope,
      baseBranch: state.baseBranch,
      maxLinesPerFile: 400,
      maxFiles: 50,
    });
    state.diffs = diffRes.diffs;
    state.totalDiffFiles = diffRes.totalDiffFiles;
    state.omittedFiles = diffRes.omittedFiles;
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
    renderBanner();
  } finally {
    state.loadingDiffs = false;
    renderDiffRegion({ preserveScroll: true });
  }
}

async function hydrateRepos(extraPath: string | null): Promise<void> {
  state.hydratingRepos = true;
  try {
    const res = await callTool<{ readonly repos: ReadonlyArray<RepoDescriptor> }>("app_list_repos", {
      ...(extraPath ? { extraPath } : {}),
    });
    const activeStatus = state.status;
    let merged = res.repos;
    if (activeStatus) {
      const hasActive = merged.some((r) => r.path === activeStatus.repoPath);
      if (hasActive) {
        merged = merged.map((r) =>
          r.path === activeStatus.repoPath
            ? {
                ...r,
                branch: activeStatus.branch.head,
                changedCount: activeStatus.totalFiles,
                active: r.isWorkspaceRoot || activeStatus.totalFiles > 0,
              }
            : r,
        );
      } else {
        const now = Date.now();
        merged = [
          {
            path: activeStatus.repoPath,
            name: activeStatus.repoName,
            projectName: activeStatus.repoName,
            branch: activeStatus.branch.head,
            isWorktree: false,
            isWorkspaceRoot: false,
            active: activeStatus.totalFiles > 0,
            changedCount: activeStatus.totalFiles,
            stagedCount: activeStatus.hasStaged ? 1 : 0,
            lastModifiedMs: now,
            lastActivityMs: now,
          },
          ...merged,
        ];
      }
    }

    state.repos = merged;
    state.hydratingRepos = false;

    if (!state.activeRepo && merged.length > 0) {
      const first = merged[0];
      if (first) {
        state.activeRepo = first.path;
        loadDraftForRepo(first.path);
        void persistPrefs();
        void refreshRepo(first.path);
        return;
      }
    }

    renderRepoBar();
    if (!state.status) {
      renderLoadingOrWorkspace();
    }
  } catch {
    state.hydratingRepos = false;
    if (!state.status) {
      renderLoadingOrWorkspace();
    }
  }
}

async function refreshRepo(repoPath?: string, silent = false): Promise<void> {
  const target = repoPath ?? state.activeRepo;
  if (!target) {
    return;
  }
  const seq = ++refreshSeq;
  const switchingRepo =
    (repoPath !== undefined && repoPath !== state.activeRepo) ||
    (state.status !== null && state.status.repoPath !== target);

  if (!silent) {
    if (switchingRepo) {
      state.loadingEntry = pickRandomLoadingEntry(state.loadingEntry);
      state.status = null;
      state.diffs = [];
      state.pinnedFileTabs = [];
      state.activeDiffTabId = state.scope === "branch" ? "branch" : "uncommitted";
      state.folderRenderLimits.clear();
      state.amendMode = false;
      loadDraftForRepo(target);
      state.lastFingerprint = null;
    }
    state.busy = true;
    state.loadingDiffs = true;
    state.errorMessage = null;
    state.confirmRestoreAll = false;
    state.confirmRestoreKey = null;
    state.confirmDiscardHunkId = null;
    state.contextMenu = null;
    renderAll({ preserveDiffScroll: !switchingRepo });
  }

  try {
    const status = await callTool<RepoStatusPayload>("app_get_status", {
      repoPath: target,
      scope: state.scope,
      baseBranch: state.baseBranch,
    });
    if (seq !== refreshSeq) {
      return;
    }
    const wasUnloaded = state.status === null;
    state.status = status;
    state.activeRepo = status.repoPath;
    state.baseBranch = status.baseBranch;
    if (wasUnloaded && state.commitMessage.length === 0) {
      loadDraftForRepo(status.repoPath);
    }

    if (!state.repos.some((r) => r.path === status.repoPath)) {
      const now = Date.now();
      state.repos = [
        {
          path: status.repoPath,
          name: status.repoName,
          projectName: status.repoName,
          branch: status.branch.head,
          isWorktree: false,
          isWorkspaceRoot: false,
          active: status.totalFiles > 0,
          changedCount: status.totalFiles,
          stagedCount: status.hasStaged ? 1 : 0,
          lastModifiedMs: now,
          lastActivityMs: now,
        },
        ...state.repos,
      ];
    } else {
      const now = Date.now();
      state.repos = state.repos.map((r) =>
        r.path === status.repoPath
          ? {
              ...r,
              branch: status.branch.head,
              changedCount: status.totalFiles,
              active: r.isWorkspaceRoot || status.totalFiles > 0,
              lastActivityMs: now,
            }
          : r,
      );
    }

    if (!silent) {
      renderAll({ preserveDiffScroll: !switchingRepo && !wasUnloaded });
    }

    const diffRes = await callTool<ProjectDiffsResponse>("app_get_diff", {
      repoPath: status.repoPath,
      scope: state.scope,
      baseBranch: status.baseBranch,
      maxLinesPerFile: 400,
      maxFiles: 50,
    });
    if (seq !== refreshSeq) {
      return;
    }
    state.diffs = diffRes.diffs;
    state.totalDiffFiles = diffRes.totalDiffFiles;
    state.omittedFiles = diffRes.omittedFiles;

    try {
      const fp = await callTool<{ readonly fingerprint: string }>("app_get_fingerprint", {
        repoPath: status.repoPath,
      });
      if (seq === refreshSeq) {
        state.lastFingerprint = fp.fingerprint;
      }
    } catch {
      // Ignore fingerprint failure.
    }
  } catch (err) {
    if (seq === refreshSeq) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (seq === refreshSeq) {
      state.busy = false;
      state.loadingDiffs = false;
      renderAll({ preserveDiffScroll: !switchingRepo, silent });
    }
  }
}

async function runMutation(fn: () => Promise<void>): Promise<void> {
  state.busy = true;
  state.errorMessage = null;
  state.contextMenu = null;
  state.confirmRestoreAll = false;
  state.confirmRestoreKey = null;
  state.confirmDiscardHunkId = null;
  renderBanner();
  renderOverlay();
  renderChangesHeaderRegion();
  renderChangesFooterRegion();
  renderDiffRegion({ preserveScroll: true });
  try {
    await fn();
    await refreshRepo();
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
    state.busy = false;
    renderBanner();
    renderChangesHeaderRegion();
    renderChangesFooterRegion();
    renderDiffRegion({ preserveScroll: true });
  }
}

function cycleRepo(delta: -1 | 1): void {
  const ordered = groupAndSortRepos(state.repos).ordered;
  if (ordered.length < 2) {
    return;
  }
  const idx = ordered.findIndex((r) => r.path === state.activeRepo);
  const nextIdx = idx === -1 ? 0 : (idx + delta + ordered.length) % ordered.length;
  const nextRepo = ordered[nextIdx];
  if (nextRepo) {
    state.activeRepo = nextRepo.path;
    state.baseBranch = null;
    void persistPrefs();
    void refreshRepo(nextRepo.path);
  }
}

async function openFileInHost(relPath: string): Promise<void> {
  if (!state.activeRepo) {
    return;
  }
  const fullPath = `${state.activeRepo.replace(/\/$/, "")}/${relPath}`;
  const encodedPath = fullPath.split("/").map(encodeURIComponent).join("/");
  const uri = `file://${encodedPath}`;
  try {
    const res = await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if (res.isError) {
      state.errorMessage = `Open File tab is only available in side-pane conversations (${relPath}).`;
      renderBanner();
    }
  } catch {
    state.errorMessage = `Open File tab is only available in side-pane conversations (${relPath}).`;
    renderBanner();
  }
}

function openSingleFileTab(item: SectionFileItem, pin = false): void {
  const section: "staged" | "unstaged" | "branch" =
    state.scope === "branch"
      ? "branch"
      : item.section === "staged"
        ? "staged"
        : "unstaged";
  const tabId = `file:${section}:${item.path}`;
  const existingIdx = state.pinnedFileTabs.findIndex((t) => t.id === tabId);

  if (existingIdx !== -1) {
    const existing = state.pinnedFileTabs[existingIdx];
    if (existing && pin && !existing.pinned) {
      state.pinnedFileTabs[existingIdx] = { ...existing, pinned: true };
    }
  } else {
    const nextTab: PinnedFileTab = {
      kind: "file",
      id: tabId,
      label: item.fileName,
      path: item.path,
      section,
      pinned: pin,
    };
    if (!pin) {
      // Reuse the single preview tab so clicking through files never clutters the tab bar.
      const previewIdx = state.pinnedFileTabs.findIndex((t) => !t.pinned);
      if (previewIdx !== -1) {
        state.pinnedFileTabs[previewIdx] = nextTab;
      } else {
        state.pinnedFileTabs.push(nextTab);
      }
    } else {
      state.pinnedFileTabs.push(nextTab);
    }
  }

  state.activeDiffTabId = tabId;
  state.activeKey = item.key;
  state.collapsedDiffKeys.delete(`${section}:${item.path}`);
  state.collapsedDiffKeys.delete(`branch:${item.path}`);

  const isNarrow = (shellDom?.root.clientWidth ?? 0) < 760;
  if (isNarrow && !state.splitNarrow) {
    state.narrowTab = "diff";
    renderNarrowTabs();
  }

  updateActiveRowHighlight();

  const expectedKey = `${section}:${item.path}`;
  const alreadyLoaded = state.diffs.some((d) => d.key === expectedKey);
  if (alreadyLoaded) {
    renderDiffRegion({ preserveScroll: false });
  } else {
    renderDiffRegion({ preserveScroll: false });
    void ensureFileDiffLoaded(item.path, section).then(() => {
      renderDiffRegion({ preserveScroll: false });
    });
  }
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback ignored inside restricted iframes.
  }
}

async function sendDiffSummaryToAgent(): Promise<void> {
  if (!state.status || !state.canUpdateContext) {
    return;
  }
  const lines = [
    `Git Diff Summary for ${state.status.repoName} (${state.status.branch.head}) — ${state.status.totalFiles} files (+${state.status.totalAdded} -${state.status.totalRemoved}):`,
    ...state.status.entries.slice(0, 60).map((e) => {
      const staged = e.stagedKind ? `staged:${e.stagedKind}` : "";
      const unstaged = e.unstagedKind ? `unstaged:${e.unstagedKind}` : "";
      const flags = [staged, unstaged].filter(Boolean).join(", ");
      const add = e.stagedStat.added + e.unstagedStat.added;
      const del = e.stagedStat.removed + e.unstagedStat.removed;
      return `- ${e.path} [${flags}] (+${add} -${del})`;
    }),
  ];
  try {
    await app.updateModelContext({
      content: [{ type: "text", text: lines.join("\n") }],
    });
  } catch {
    // Ignore when host surface disallows context updates.
  }
}

function buildRepoSwitcherBar(): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "repo-bar";

  const prevBtn = document.createElement("button");
  prevBtn.className = "icon-btn";
  prevBtn.type = "button";
  prevBtn.title = "Previous project / worktree ([)";
  prevBtn.setAttribute("aria-label", "Previous project or worktree");
  prevBtn.disabled = state.repos.length < 2;
  prevBtn.textContent = "‹";
  prevBtn.addEventListener("click", () => cycleRepo(-1));

  const nextBtn = document.createElement("button");
  nextBtn.className = "icon-btn";
  nextBtn.type = "button";
  nextBtn.title = "Next project / worktree (])";
  nextBtn.setAttribute("aria-label", "Next project or worktree");
  nextBtn.disabled = state.repos.length < 2;
  nextBtn.textContent = "›";
  nextBtn.addEventListener("click", () => cycleRepo(1));

  const activeDesc = state.repos.find((r) => r.path === state.activeRepo);

  const trigger = document.createElement("button");
  trigger.className = "repo-switcher-trigger";
  trigger.type = "button";
  trigger.setAttribute("popovertarget", "repo-switcher-popover");
  trigger.title = state.activeRepo ?? "Search projects, worktrees, or branches";

  const mainText = document.createElement("span");
  mainText.className = "repo-trigger-main";

  const nameSpan = document.createElement("span");
  nameSpan.className = "repo-trigger-name";
  nameSpan.textContent = activeDesc
    ? activeDesc.isWorktree && activeDesc.projectName !== activeDesc.name
      ? `${activeDesc.projectName} / ${activeDesc.name}`
      : activeDesc.name
    : (state.status?.repoName ?? "Select repository…");
  mainText.appendChild(nameSpan);

  const branchSpan = document.createElement("span");
  branchSpan.className = "repo-trigger-branch";
  const branchText = state.status?.branch.head ?? activeDesc?.branch ?? "";
  branchSpan.textContent = branchText ? `⑂ ${branchText}` : "";
  mainText.appendChild(branchSpan);
  trigger.appendChild(mainText);

  if (activeDesc?.isWorktree) {
    const badge = document.createElement("span");
    badge.className = "wt-badge";
    badge.textContent = "worktree";
    trigger.appendChild(badge);
  }

  const chevron = document.createElement("span");
  chevron.className = "chevron";
  chevron.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6 8 9.5 11.5 6"/></svg>`;
  trigger.appendChild(chevron);

  const popover = document.createElement("div");
  popover.id = "repo-switcher-popover";
  popover.className = "repo-popover";
  popover.setAttribute("popover", "auto");

  const searchInput = document.createElement("input");
  searchInput.className = "repo-search-input";
  searchInput.type = "search";
  searchInput.placeholder = "Search projects, worktrees, branches, or paste path…";
  searchInput.value = state.repoSearchQuery;

  const listWrap = document.createElement("div");
  listWrap.className = "repo-list-scroll";

  const populateRepoList = (query: string): void => {
    listWrap.innerHTML = "";
    const now = Date.now();
    const grouped = groupAndSortRepos(state.repos, query);

    const appendRepoRow = (repo: RepoDescriptor): void => {
      const opt = document.createElement("button");
      opt.type = "button";
      opt.className = "repo-option";
      opt.dataset["selected"] = String(repo.path === state.activeRepo);

      const left = document.createElement("span");
      left.className = "repo-option-left";

      const top = document.createElement("span");
      top.className = "repo-option-top";

      if (repo.active) {
        const dot = document.createElement("span");
        dot.className = "active-dot";
        dot.title = repo.isWorkspaceRoot ? "Active workspace" : "Has uncommitted changes";
        top.appendChild(dot);
      }

      const nm = document.createElement("span");
      nm.className = "repo-option-name";
      nm.textContent =
        repo.isWorktree && repo.projectName !== repo.name
          ? `${repo.projectName} / ${repo.name}`
          : repo.name;
      top.appendChild(nm);

      if (repo.isWorktree) {
        const wt = document.createElement("span");
        wt.className = "wt-badge";
        wt.textContent = "wt";
        top.appendChild(wt);
      }
      left.appendChild(top);

      const pathEl = document.createElement("span");
      pathEl.className = "repo-option-path";
      pathEl.textContent = repo.path;
      left.appendChild(pathEl);

      const meta = document.createElement("span");
      meta.className = "repo-option-meta";

      const br = document.createElement("span");
      br.className = "repo-option-branch";
      br.textContent = `⑂ ${repo.branch}`;
      meta.appendChild(br);

      if (repo.changedCount > 0) {
        const dirty = document.createElement("span");
        dirty.className = "repo-dirty-pill";
        dirty.textContent = String(repo.changedCount);
        dirty.title = `${repo.changedCount} uncommitted change(s)`;
        meta.appendChild(dirty);
      }

      const rel = formatRelativeRecency(repo.lastActivityMs, now);
      if (rel) {
        const recency = document.createElement("span");
        recency.className = "repo-recency";
        recency.textContent = rel;
        meta.appendChild(recency);
      }

      opt.append(left, meta);
      opt.addEventListener("click", () => {
        popover.hidePopover();
        state.repoSearchQuery = "";
        state.activeRepo = repo.path;
        state.baseBranch = null;
        void persistPrefs();
        void refreshRepo(repo.path);
      });
      listWrap.appendChild(opt);
    };

    if (grouped.active.length > 0) {
      const activeExpanded = query.trim().length > 0 || state.showActiveRepos;
      const activeToggle = document.createElement("button");
      activeToggle.type = "button";
      activeToggle.className = "repo-group-toggle";
      activeToggle.setAttribute("aria-expanded", String(activeExpanded));
      activeToggle.textContent = `${activeExpanded ? "▾" : "▸"} Active (${grouped.active.length})`;
      activeToggle.addEventListener("click", () => {
        state.showActiveRepos = !state.showActiveRepos;
        populateRepoList(searchInput.value);
      });
      listWrap.appendChild(activeToggle);

      if (activeExpanded) {
        for (const repo of grouped.active) {
          appendRepoRow(repo);
        }
      }
    }

    if (grouped.inactive.length > 0) {
      const forceExpand = query.trim().length > 0 || grouped.active.length === 0;
      const expanded = forceExpand || state.showInactiveRepos;
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "repo-group-toggle";
      toggleBtn.setAttribute("aria-expanded", String(expanded));
      toggleBtn.textContent = `${expanded ? "▾" : "▸"} Inactive / Clean (${grouped.inactive.length})`;
      toggleBtn.addEventListener("click", () => {
        state.showInactiveRepos = !state.showInactiveRepos;
        populateRepoList(searchInput.value);
      });
      listWrap.appendChild(toggleBtn);

      if (expanded) {
        for (const repo of grouped.inactive) {
          appendRepoRow(repo);
        }
      }
    }

    const trimmed = query.trim();
    if (trimmed.startsWith("/") || trimmed.startsWith("~/")) {
      const openCustom = document.createElement("button");
      openCustom.type = "button";
      openCustom.className = "repo-option";
      openCustom.textContent = `Open repository at "${trimmed}"`;
      openCustom.addEventListener("click", () => {
        popover.hidePopover();
        state.repoSearchQuery = "";
        void refreshRepo(trimmed).then(() => persistPrefs());
      });
      listWrap.appendChild(openCustom);
    } else if (grouped.ordered.length === 0) {
      const none = document.createElement("div");
      none.className = "section-empty";
      none.textContent = state.hydratingRepos
        ? "Scanning repositories & worktrees…"
        : "No matching projects or worktrees. Paste an absolute path or ~/path.";
      listWrap.appendChild(none);
    }
  };

  refreshOpenRepoPopoverList = () => populateRepoList(searchInput.value);

  searchInput.addEventListener("input", () => {
    state.repoSearchQuery = searchInput.value;
    populateRepoList(searchInput.value);
  });
  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      const firstBtn = listWrap.querySelector<HTMLButtonElement>(".repo-option");
      firstBtn?.click();
    }
  });
  popover.addEventListener("toggle", () => {
    if (popover.matches(":popover-open")) {
      populateRepoList(searchInput.value);
      requestAnimationFrame(() => {
        searchInput.focus();
        searchInput.select();
      });
    }
  });

  populateRepoList(state.repoSearchQuery);
  popover.append(searchInput, listWrap);

  const refreshBtn = document.createElement("button");
  refreshBtn.className = "icon-btn";
  refreshBtn.type = "button";
  refreshBtn.title = "Refresh repos, worktrees, status, and diff (r)";
  refreshBtn.setAttribute("aria-label", "Refresh");
  refreshBtn.disabled = state.busy;
  refreshBtn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.3-3.4"/><path d="M13 3v2.5h-2.5"/></svg>`;
  refreshBtn.addEventListener("click", () => {
    void hydrateRepos(state.activeRepo).finally(() => void refreshRepo());
  });

  bar.append(prevBtn, trigger, nextBtn, refreshBtn, popover);
  return bar;
}

function buildContextMenu(): HTMLElement | null {
  const ctx = state.contextMenu;
  if (!ctx) {
    return null;
  }
  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.setAttribute("role", "menu");
  const maxX = Math.max(8, window.innerWidth - 220);
  const maxY = Math.max(8, window.innerHeight - 280);
  menu.style.insetInlineStart = `${Math.min(ctx.x, maxX)}px`;
  menu.style.insetBlockStart = `${Math.min(ctx.y, maxY)}px`;

  const addAction = (label: string, onClick: () => void, danger = false): void => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = danger ? "menu-item menu-item-danger" : "menu-item";
    btn.textContent = label;
    btn.addEventListener("click", () => {
      state.contextMenu = null;
      renderOverlay();
      onClick();
    });
    menu.appendChild(btn);
  };
  const addSep = (): void => {
    const sep = document.createElement("div");
    sep.className = "menu-sep";
    menu.appendChild(sep);
  };

  if (ctx.kind === "file") {
    const item = ctx.item;
    if (state.scope === "uncommitted") {
      const isStaged = item.checkState === "checked";
      addAction(isStaged ? "Unstage File" : "Stage File", () => {
        void runMutation(async () => {
          if (!state.activeRepo) return;
          await callTool(isStaged ? "app_unstage" : "app_stage", {
            repoPath: state.activeRepo,
            paths: [item.path],
          });
        });
      });
      if (!isStaged) {
        addAction(
          item.kind === "untracked" ? "Delete Untracked File" : "Discard Changes",
          () => {
            // Diff cards always use `unstaged:<path>` regardless of sidebar groupBy mode.
            state.confirmRestoreKey = `unstaged:${item.path}`;
            openSingleFileTab({ ...item, section: "unstaged" }, false);
          },
          true,
        );
      }
      addSep();
      addAction("Unstaged Changes", () => {
        state.activeDiffTabId = "unstaged";
        renderDiffRegion({ preserveScroll: false });
      });
      addAction("Staged Changes", () => {
        state.activeDiffTabId = "staged";
        renderDiffRegion({ preserveScroll: false });
      });
      addSep();
    }
    addAction("Copy Path", () => {
      const full = state.activeRepo ? `${state.activeRepo}/${item.path}` : item.path;
      void copyText(full);
    });
    addAction("Copy Relative Path", () => {
      void copyText(item.path);
    });
    addSep();
    addAction("Open File Diff", () => openSingleFileTab(item, false));
    addAction("Open File Diff (New Tab)", () => openSingleFileTab(item, true));
    addAction("Jump in Project Diff", () => {
      state.activeDiffTabId = state.scope === "branch" ? "branch" : "uncommitted";
      const isNarrow = (shellDom?.root.clientWidth ?? 0) < 760;
      if (isNarrow && !state.splitNarrow) {
        state.narrowTab = "diff";
        renderNarrowTabs();
      }
      renderDiffRegion({ preserveScroll: false });
      requestAnimationFrame(() => scrollToDiffForItem(item));
    });
    addAction("View File", () => void openFileInHost(item.path));
  } else {
    const folder = ctx.folder;
    if (state.scope === "uncommitted") {
      const isStaged = folder.checkState === "checked";
      addAction(isStaged ? "Unstage Folder" : "Stage Folder", () => {
        void runMutation(async () => {
          if (!state.activeRepo) return;
          await callTool(isStaged ? "app_unstage" : "app_stage", {
            repoPath: state.activeRepo,
            paths: folder.filePaths,
          });
        });
      });
      addSep();
    }
    addAction("Copy Folder Path", () => {
      const full = state.activeRepo ? `${state.activeRepo}/${folder.fullPath}` : folder.fullPath;
      void copyText(full);
    });
    addAction("Copy Relative Path", () => {
      void copyText(folder.fullPath);
    });
  }

  return menu;
}

function attachResizerBehavior(resizer: HTMLElement, changesPaneEl: HTMLElement): void {
  resizer.addEventListener("pointerdown", (startEv) => {
    startEv.preventDefault();
    resizer.setPointerCapture(startEv.pointerId);
    resizer.dataset["dragging"] = "true";
    const startX = startEv.clientX;
    const startWidth = state.sidebarWidthPx;

    const onMove = (moveEv: PointerEvent): void => {
      const delta = startX - moveEv.clientX;
      const clamped = Math.max(260, Math.min(540, startWidth + delta));
      state.sidebarWidthPx = clamped;
      changesPaneEl.style.setProperty("--sidebar-width", `${clamped}px`);
    };

    const onUp = (): void => {
      resizer.dataset["dragging"] = "false";
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  });
}

function renderRepoBar(): void {
  const dom = ensureShellDom();
  if (!dom) return;

  const isLoadingRepo = !state.status && (state.busy || state.hydratingRepos);
  if (isLoadingRepo && state.repos.length === 0) {
    dom.repoBarSlot.innerHTML = "";
    refreshOpenRepoPopoverList = null;
    return;
  }

  const openPopover = dom.repoBarSlot.querySelector<HTMLElement>("#repo-switcher-popover");
  if (openPopover?.matches(":popover-open") && refreshOpenRepoPopoverList) {
    refreshOpenRepoPopoverList();
    return;
  }

  dom.repoBarSlot.innerHTML = "";
  dom.repoBarSlot.appendChild(buildRepoSwitcherBar());
}

function renderBanner(): void {
  const dom = ensureShellDom();
  if (!dom) return;
  dom.bannerSlot.innerHTML = "";
  if (!state.errorMessage) {
    return;
  }
  const banner = document.createElement("div");
  banner.className = "status-banner";
  const text = document.createElement("span");
  text.textContent = state.errorMessage;
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn btn-ghost";
  closeBtn.type = "button";
  closeBtn.textContent = "Dismiss";
  closeBtn.addEventListener("click", () => {
    state.errorMessage = null;
    renderBanner();
  });
  banner.append(text, closeBtn);
  dom.bannerSlot.appendChild(banner);
}

function renderOverlay(): void {
  const dom = ensureShellDom();
  if (!dom) return;
  dom.overlaySlot.innerHTML = "";
  const menu = buildContextMenu();
  if (menu) {
    dom.overlaySlot.appendChild(menu);
  }
}

function renderNarrowTabs(): void {
  const dom = ensureShellDom();
  if (!dom) return;
  dom.root.dataset["narrowTab"] = state.narrowTab;
  dom.root.dataset["splitNarrow"] = String(state.splitNarrow);

  dom.narrowTabsSlot.innerHTML = "";
  if (!state.status) {
    return;
  }

  const narrowTabs = document.createElement("div");
  narrowTabs.className = "narrow-tabs";
  narrowTabs.setAttribute("role", "tablist");

  const changesTab = document.createElement("button");
  changesTab.className = "narrow-tab-btn";
  changesTab.type = "button";
  changesTab.setAttribute("role", "tab");
  changesTab.setAttribute(
    "aria-selected",
    String(!state.splitNarrow && state.narrowTab === "changes"),
  );
  changesTab.textContent = `Changes (${state.status.totalFiles.toLocaleString()})`;
  changesTab.addEventListener("click", () => {
    state.splitNarrow = false;
    state.narrowTab = "changes";
    renderNarrowTabs();
  });

  const diffTab = document.createElement("button");
  diffTab.className = "narrow-tab-btn";
  diffTab.type = "button";
  diffTab.setAttribute("role", "tab");
  diffTab.setAttribute("aria-selected", String(!state.splitNarrow && state.narrowTab === "diff"));
  const diffLabel = document.createElement("span");
  diffLabel.textContent = "Diff";
  const diffStats = document.createElement("span");
  diffStats.className = "diff-stats";
  const addSpan = document.createElement("span");
  addSpan.className = "stat-add";
  addSpan.textContent = `+${state.status.totalAdded.toLocaleString()}`;
  const delSpan = document.createElement("span");
  delSpan.className = "stat-del";
  delSpan.textContent = `-${state.status.totalRemoved.toLocaleString()}`;
  diffStats.append(addSpan, delSpan);
  diffTab.append(diffLabel, diffStats);
  diffTab.addEventListener("click", () => {
    state.splitNarrow = false;
    state.narrowTab = "diff";
    renderNarrowTabs();
  });

  const splitNarrowBtn = document.createElement("button");
  splitNarrowBtn.className = "btn btn-ghost";
  splitNarrowBtn.type = "button";
  splitNarrowBtn.textContent = state.splitNarrow ? "Single" : "Split";
  splitNarrowBtn.addEventListener("click", () => {
    state.splitNarrow = !state.splitNarrow;
    renderNarrowTabs();
  });

  narrowTabs.append(changesTab, diffTab, splitNarrowBtn);
  dom.narrowTabsSlot.appendChild(narrowTabs);
}

function buildDiffCallbacks(orderedDiffs: ReadonlyArray<FileDiff>): DiffCallbacks {
  return {
    onSelectTab: (tabId) => {
      state.activeDiffTabId = tabId;
      state.focusedHunkId = null;
      state.confirmDiscardHunkId = null;
      renderDiffRegion({ preserveScroll: false });
    },
    onCloseTab: (tabId) => {
      state.pinnedFileTabs = state.pinnedFileTabs.filter((t) => t.id !== tabId);
      if (state.activeDiffTabId === tabId) {
        state.activeDiffTabId = state.scope === "branch" ? "branch" : "uncommitted";
      }
      renderDiffRegion({ preserveScroll: false });
    },
    onToggleDiffStyle: (style) => {
      state.diffStyle = style;
      void persistPrefs();
      renderChangesHeaderRegion();
      renderDiffRegion({ preserveScroll: true });
    },
    onNavigateHunk: (delta) => navigateHunk(delta),
    onToggleCardCollapse: (key) => toggleDiffCardInPlace(key, orderedDiffs),
    onCollapseAllDiffs: (collapse) => {
      state.collapsedDiffKeys.clear();
      if (collapse) {
        for (const d of orderedDiffs) {
          state.collapsedDiffKeys.add(d.key);
        }
      }
      renderDiffRegion({ preserveScroll: true });
    },
    onOpenFile: (path) => void openFileInHost(path),
    onStageAll: () =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_stage", { repoPath: state.activeRepo, paths: [] });
      }),
    onUnstageAll: () =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_unstage", { repoPath: state.activeRepo, paths: [] });
      }),
    onStageFile: (path) => {
      // Match Zed: auto-collapse a file's staged diff card after staging from Project Diff.
      state.collapsedDiffKeys.add(`staged:${path}`);
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_stage", { repoPath: state.activeRepo, paths: [path] });
      });
    },
    onUnstageFile: (path) =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_unstage", { repoPath: state.activeRepo, paths: [path] });
      }),
    onStageHunk: (patch, direction) =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_stage_hunk", {
          repoPath: state.activeRepo,
          patch,
          direction,
        });
      }),
    onRequestDiscardHunk: (hunkId) => {
      state.confirmDiscardHunkId = hunkId;
      renderDiffRegion({ preserveScroll: true });
    },
    onConfirmDiscardHunk: (patch) =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_stage_hunk", {
          repoPath: state.activeRepo,
          patch,
          direction: "discard",
        });
      }),
    onRequestRestoreFile: (key) => {
      state.confirmRestoreKey = key;
      renderDiffRegion({ preserveScroll: true });
    },
    onConfirmRestoreFile: (path, untracked) =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_restore", {
          repoPath: state.activeRepo,
          paths: [path],
          includeUntracked: untracked,
        });
      }),
    onLoadFullDiff: (diff) => {
      if (!state.activeRepo) return;
      state.loadingFullKey = diff.key;
      renderDiffRegion({ preserveScroll: true });
      void callTool<ProjectDiffsResponse>("app_get_diff", {
        repoPath: state.activeRepo,
        scope: state.scope,
        baseBranch: state.baseBranch,
        section: diff.section,
        paths: [diff.path],
        maxLinesPerFile: 0,
      })
        .then((res) => {
          const replacement = res.diffs.find((d) => d.key === diff.key);
          if (replacement) {
            state.diffs = state.diffs.map((d) => (d.key === diff.key ? replacement : d));
          }
        })
        .catch((err: unknown) => {
          state.errorMessage = err instanceof Error ? err.message : String(err);
          renderBanner();
        })
        .finally(() => {
          state.loadingFullKey = null;
          renderDiffRegion({ preserveScroll: true });
        });
    },
  };
}

function toggleDiffCardInPlace(key: string, orderedDiffs: ReadonlyArray<FileDiff>): void {
  const collapsed = !state.collapsedDiffKeys.has(key);
  if (collapsed) {
    state.collapsedDiffKeys.add(key);
  } else {
    state.collapsedDiffKeys.delete(key);
  }

  const dom = shellDom;
  if (!dom) return;

  const card = dom.diffPaneEl.querySelector<HTMLElement>(
    `.diff-card[data-diff-key="${CSS.escape(key)}"]`,
  );
  if (!card) {
    renderDiffRegion({ preserveScroll: true });
    return;
  }

  const chev = card.querySelector<HTMLElement>(".diff-collapse-btn .chevron");
  if (chev) {
    chev.dataset["collapsed"] = String(collapsed);
  }
  const collapseBtn = card.querySelector<HTMLElement>(".diff-collapse-btn");
  collapseBtn?.setAttribute("aria-expanded", String(!collapsed));
  const titleArea = card.querySelector<HTMLElement>(".diff-card-title");
  titleArea?.setAttribute("aria-expanded", String(!collapsed));

  const body = card.querySelector<HTMLElement>(".diff-card-body");
  if (body) {
    body.dataset["collapsed"] = String(collapsed);
    if (!collapsed && body.dataset["populated"] !== "true") {
      const diff = orderedDiffs.find((d) => d.key === key);
      if (diff) {
        const callbacks = buildDiffCallbacks(orderedDiffs);
        populateDiffCardBody(
          body,
          diff,
          {
            scope: state.scope,
            diffStyle: state.diffStyle,
            focusedHunkId: state.focusedHunkId,
            confirmDiscardHunkId: state.confirmDiscardHunkId,
            loadingFullKey: state.loadingFullKey,
            busy: state.busy,
          },
          callbacks,
        );
      }
    }
  }

  // Update the toolbar Collapse All / Expand All button label in place.
  const allCollapsed =
    orderedDiffs.length > 0 && orderedDiffs.every((d) => state.collapsedDiffKeys.has(d.key));
  const toolbarButtons = dom.diffPaneEl.querySelectorAll<HTMLButtonElement>(".diff-toolbar-right .btn");
  const lastBtn = toolbarButtons[toolbarButtons.length - 1];
  if (lastBtn && (lastBtn.textContent === "Collapse All" || lastBtn.textContent === "Expand All")) {
    lastBtn.textContent = allCollapsed ? "Expand All" : "Collapse All";
  }
}

function renderDiffRegion(options: { readonly preserveScroll: boolean }): void {
  const dom = ensureShellDom();
  if (!dom || !state.status) {
    return;
  }

  const prevScrollTop = options.preserveScroll && diffScrollEl ? diffScrollEl.scrollTop : 0;
  const sections = computeSections();
  const tabs = buildDiffTabs();
  if (!tabs.some((t) => t.id === state.activeDiffTabId)) {
    state.activeDiffTabId = tabs[0]?.id ?? "uncommitted";
  }
  const orderedDiffs = filterAndOrderDiffs(state.diffs, sections, tabs);
  const tabAdded = orderedDiffs.reduce((sum, d) => sum + d.added, 0);
  const tabRemoved = orderedDiffs.reduce((sum, d) => sum + d.removed, 0);

  diffScrollEl = renderDiffPane(
    dom.diffPaneEl,
    {
      tabs,
      activeTabId: state.activeDiffTabId,
      diffs: orderedDiffs,
      totalAdded: state.activeDiffTabId === "uncommitted" ? state.status.totalAdded : tabAdded,
      totalRemoved: state.activeDiffTabId === "uncommitted" ? state.status.totalRemoved : tabRemoved,
      omittedFiles: state.activeDiffTabId === "uncommitted" ? state.omittedFiles : 0,
      totalDiffFiles: state.totalDiffFiles,
      scope: state.scope,
      diffStyle: state.diffStyle,
      collapsedDiffKeys: state.collapsedDiffKeys,
      confirmRestoreKey: state.confirmRestoreKey,
      confirmDiscardHunkId: state.confirmDiscardHunkId,
      loadingFullKey: state.loadingFullKey,
      focusedHunkId: state.focusedHunkId,
      hasStaged: state.status.hasStaged,
      hasUnstaged: state.status.hasUnstaged,
      busy: state.busy,
      loading: state.loadingDiffs,
    },
    buildDiffCallbacks(orderedDiffs),
  );

  if (options.preserveScroll && prevScrollTop > 0) {
    diffScrollEl.scrollTop = prevScrollTop;
  }
  setupScrollSync(diffScrollEl);
}

function buildTreeRenderState(sections: ReadonlyArray<SectionGroup>): TreeRenderState | null {
  if (!state.status) {
    return null;
  }
  return {
    status: state.status,
    sections,
    view: state.view,
    groupBy: state.groupBy,
    diffStyle: state.diffStyle,
    scope: state.scope,
    filterQuery: state.filterQuery,
    activeKey: state.activeKey,
    collapsedSections: state.collapsedSections,
    collapsedDirs: state.collapsedDirs,
    folderRenderLimits: state.folderRenderLimits,
    busy: state.busy,
    canUpdateContext: state.canUpdateContext,
    confirmRestoreAll: state.confirmRestoreAll,
    commitMessage: state.commitMessage,
    amendMode: state.amendMode,
  };
}

function toggleSectionInPlace(sectionId: SectionId): void {
  const collapsed = !state.collapsedSections.has(sectionId);
  if (collapsed) {
    state.collapsedSections.add(sectionId);
  } else {
    state.collapsedSections.delete(sectionId);
  }
  void persistPrefs();

  const dom = shellDom;
  if (!dom) return;

  const block = dom.treeScrollEl.querySelector<HTMLElement>(
    `.section-block[data-section-id="${CSS.escape(sectionId)}"]`,
  );
  const body = block?.querySelector<HTMLElement>(":scope > .section-body");
  const header = block?.querySelector<HTMLElement>(":scope > .section-header");
  const chev = header?.querySelector<HTMLElement>(".chevron");

  if (block && body && header && chev) {
    header.setAttribute("aria-expanded", String(!collapsed));
    chev.dataset["collapsed"] = String(collapsed);
    body.dataset["collapsed"] = String(collapsed);
    if (!collapsed && body.childElementCount === 0) {
      // Section was initially collapsed; populate the tree cleanly while preserving scroll.
      renderChangesTreeRegion();
    }
    return;
  }

  renderChangesTreeRegion();
}

function buildTreeCallbacks(sections: ReadonlyArray<SectionGroup>): TreeCallbacks {
  return {
    onChangeScope: (scope, baseBranch) => {
      state.scope = scope;
      state.baseBranch = baseBranch;
      state.activeDiffTabId = scope === "branch" ? "branch" : "uncommitted";
      void persistPrefs();
      void refreshRepo();
    },
    onChangeView: (view) => {
      state.view = view;
      void persistPrefs();
      renderChangesHeaderRegion();
      renderChangesTreeRegion();
    },
    onChangeGroupBy: (groupBy) => {
      state.groupBy = groupBy;
      void persistPrefs();
      renderChangesHeaderRegion();
      renderChangesTreeRegion();
      renderDiffRegion({ preserveScroll: true });
    },
    onChangeDiffStyle: (style) => {
      state.diffStyle = style;
      void persistPrefs();
      renderChangesHeaderRegion();
      renderDiffRegion({ preserveScroll: true });
    },
    onChangeFilter: (query) => {
      state.filterQuery = query;
      // Only update the tree and diff list; leave the header & filter input untouched.
      renderChangesTreeRegion();
      renderDiffRegion({ preserveScroll: true });
    },
    onFocusDiff: () => {
      state.activeDiffTabId = state.scope === "branch" ? "branch" : "uncommitted";
      const isNarrow = (shellDom?.root.clientWidth ?? 0) < 760;
      if (isNarrow && !state.splitNarrow) {
        state.narrowTab = "diff";
        renderNarrowTabs();
      }
      renderDiffRegion({ preserveScroll: false });
      diffScrollEl?.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? "instant" : "smooth",
      });
    },
    onToggleSection: (sectionId) => toggleSectionInPlace(sectionId),
    onToggleFolder: (folderId) => {
      if (state.collapsedDirs.has(folderId)) {
        state.collapsedDirs.delete(folderId);
      } else {
        state.collapsedDirs.add(folderId);
      }
      void persistPrefs();
      renderChangesTreeRegion();
    },
    onExpandFolderLimit: (listKey) => {
      const defaultLimit = listKey.startsWith("section:") ? 200 : 100;
      const cur = state.folderRenderLimits.get(listKey) ?? defaultLimit;
      state.folderRenderLimits.set(listKey, cur + 200);
      renderChangesTreeRegion();
    },
    onToggleAllFolders: (collapse) => {
      state.collapsedDirs.clear();
      if (collapse) {
        for (const sec of sections) {
          for (const node of flattenVisibleNodes(sec.nodes, new Set())) {
            if (node._tag === "Folder") {
              state.collapsedDirs.add(node.id);
            }
          }
        }
      }
      void persistPrefs();
      renderChangesTreeRegion();
    },
    onSelectFile: (item, openPinnedTab) => {
      openSingleFileTab(item, openPinnedTab);
    },
    onContextMenuFile: (item, x, y) => {
      state.contextMenu = { kind: "file", item, x, y };
      renderOverlay();
    },
    onContextMenuFolder: (folder, x, y) => {
      state.contextMenu = { kind: "folder", folder, x, y };
      renderOverlay();
    },
    onStagePaths: (paths) =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_stage", { repoPath: state.activeRepo, paths });
      }),
    onUnstagePaths: (paths) =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_unstage", { repoPath: state.activeRepo, paths });
      }),
    onRestoreAll: () =>
      void runMutation(async () => {
        if (!state.activeRepo) return;
        await callTool("app_restore", {
          repoPath: state.activeRepo,
          paths: [],
          includeUntracked: false,
        });
      }),
    onToggleConfirmRestoreAll: (armed) => {
      state.confirmRestoreAll = armed;
      renderChangesHeaderRegion();
    },
    onSendContextToAgent: () => void sendDiffSummaryToAgent(),
    onChangeCommitMessage: (val) => {
      state.commitMessage = val;
      if (state.activeRepo) {
        if (val.length > 0) {
          state.commitDrafts[state.activeRepo] = val;
        } else {
          delete state.commitDrafts[state.activeRepo];
        }
        schedulePersistDrafts();
      }
      const btn = shellDom?.footerSlot.querySelector<HTMLButtonElement>(
        ".commit-actions-row .btn-primary",
      );
      if (btn && state.status) {
        btn.disabled = !canCommitChanges(state.status, val, state.amendMode, state.busy);
      }
    },
    onToggleAmendMode: (amend) => {
      state.amendMode = amend;
      if (amend && state.commitMessage.trim().length === 0 && state.status?.lastCommitSubject) {
        state.commitMessage = state.status.lastCommitSubject;
      }
      renderChangesFooterRegion();
    },
    onCommit: (stageAllTracked) =>
      void runMutation(async () => {
        if (!state.activeRepo || !state.status) return;
        if (!canCommitChanges(state.status, state.commitMessage, state.amendMode, false)) {
          return;
        }
        const repo = state.activeRepo;
        await callTool("app_commit", {
          repoPath: repo,
          message: state.commitMessage,
          amend: state.amendMode,
          stageAllTracked,
        });
        state.commitMessage = "";
        delete state.commitDrafts[repo];
        state.amendMode = false;
        void persistPrefs();
      }),
  };
}

function renderChangesHeaderRegion(allowSkipIfPopoverOpen = false): void {
  const dom = ensureShellDom();
  if (!dom || !state.status) return;
  if (allowSkipIfPopoverOpen && dom.headerSlot.querySelector("[popover]:popover-open")) {
    return;
  }
  const sections = computeSections();
  const treeState = buildTreeRenderState(sections);
  if (!treeState) return;
  renderChangesHeader(dom.headerSlot, treeState, buildTreeCallbacks(sections));
}

function renderChangesTreeRegion(): void {
  const dom = ensureShellDom();
  if (!dom || !state.status) return;
  const sections = computeSections();
  const treeState = buildTreeRenderState(sections);
  if (!treeState) return;
  renderChangesTree(dom.treeScrollEl, treeState, buildTreeCallbacks(sections));
}

function renderChangesFooterRegion(): void {
  const dom = ensureShellDom();
  if (!dom || !state.status) return;
  const sections = computeSections();
  const treeState = buildTreeRenderState(sections);
  if (!treeState) return;
  renderChangesFooter(dom.footerSlot, treeState, buildTreeCallbacks(sections));
}

function renderChangesRegion(allowSkipHeaderPopover = false): void {
  const dom = ensureShellDom();
  if (!dom || !state.status) return;
  const sections = computeSections();
  const treeState = buildTreeRenderState(sections);
  if (!treeState) return;
  const callbacks = buildTreeCallbacks(sections);
  if (!(allowSkipHeaderPopover && dom.headerSlot.querySelector("[popover]:popover-open"))) {
    renderChangesHeader(dom.headerSlot, treeState, callbacks);
  }
  renderChangesTree(dom.treeScrollEl, treeState, callbacks);
  renderChangesFooter(dom.footerSlot, treeState, callbacks);
}

function renderLoadingOrWorkspace(): void {
  const dom = ensureShellDom();
  if (!dom) return;

  if (!state.status) {
    dom.workspaceEl.hidden = true;
    dom.narrowTabsSlot.innerHTML = "";
    dom.loadingSlot.hidden = false;
    dom.loadingSlot.innerHTML = "";

    const isLoadingRepo = state.busy || state.hydratingRepos;
    if (isLoadingRepo) {
      const sublabel =
        state.loadingEntry.kind === "quote"
          ? state.activeRepo
            ? `Loading ${basenameOf(state.activeRepo)}…`
            : "Loading Git Panel…"
          : undefined;
      dom.loadingSlot.appendChild(renderLoadingScreen(state.loadingEntry, sublabel));
    } else {
      const empty = document.createElement("div");
      empty.className = "empty-pane";
      empty.textContent = "Pick a repository or worktree above.";
      dom.loadingSlot.appendChild(empty);
    }
    return;
  }

  dom.loadingSlot.hidden = true;
  dom.loadingSlot.innerHTML = "";
  dom.workspaceEl.hidden = false;
}

function renderAll(options: { readonly preserveDiffScroll?: boolean; readonly silent?: boolean } = {}): void {
  const dom = ensureShellDom();
  if (!dom) return;

  renderRepoBar();
  renderBanner();
  renderLoadingOrWorkspace();
  if (state.status) {
    renderNarrowTabs();
    renderDiffRegion({ preserveScroll: options.preserveDiffScroll ?? true });
    renderChangesRegion(options.silent ?? false);
  }
  renderOverlay();
}

// Dismiss floating context menu on outside click or Escape (never re-renders workspace).
document.addEventListener("pointerdown", (ev) => {
  if (!state.contextMenu) {
    return;
  }
  const target = ev.target;
  if (target instanceof HTMLElement && target.closest(".context-menu")) {
    return;
  }
  state.contextMenu = null;
  renderOverlay();
});

// Keyboard shortcuts: [ / ] cycle repos, n/p hunks, r refresh.
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && state.contextMenu) {
    state.contextMenu = null;
    renderOverlay();
    return;
  }

  const target = ev.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return;
  }

  if (ev.key === "r" && !ev.metaKey && !ev.ctrlKey) {
    ev.preventDefault();
    void refreshRepo();
  } else if (ev.key === "[") {
    ev.preventDefault();
    cycleRepo(-1);
  } else if (ev.key === "]") {
    ev.preventDefault();
    cycleRepo(1);
  } else if (ev.key === "n") {
    ev.preventDefault();
    navigateHunk(1);
  } else if (ev.key === "p") {
    ev.preventDefault();
    navigateHunk(-1);
  }
});

// Visibility-gated lightweight auto-refresh every 3.5s (only reloads if fingerprint changes).
window.setInterval(() => {
  if (
    document.visibilityState !== "visible" ||
    state.busy ||
    state.loadingDiffs ||
    !state.activeRepo
  ) {
    return;
  }
  const repo = state.activeRepo;
  void callTool<{ readonly fingerprint: string }>("app_get_fingerprint", { repoPath: repo })
    .then((res) => {
      if (state.activeRepo !== repo) {
        return;
      }
      if (state.lastFingerprint !== null && state.lastFingerprint !== res.fingerprint) {
        state.lastFingerprint = res.fingerprint;
        void refreshRepo(repo, true);
      } else {
        state.lastFingerprint = res.fingerprint;
      }
    })
    .catch(() => {
      // Ignore transient poll errors.
    });
}, AUTO_POLL_MS);

// Register MCP App handlers BEFORE connect() so no initial notification is missed.
app.ontoolresult = (result) => {
  try {
    const payload = extractStructured<BootstrapPayload>(result);
    state.repos = payload.repos;
    applyPrefs(payload.prefs);
    state.activeRepo = payload.activeRepo;
    loadDraftForRepo(payload.activeRepo);
    state.status = payload.status;
    if (payload.repos.length === 0) {
      state.hydratingRepos = true;
      void hydrateRepos(payload.activeRepo);
    } else {
      state.hydratingRepos = false;
    }
    if (payload.activeRepo) {
      if (payload.status) {
        renderAll({ preserveDiffScroll: false });
        void loadDiffsOnly(payload.activeRepo);
      } else {
        void refreshRepo(payload.activeRepo);
      }
    } else {
      renderAll({ preserveDiffScroll: false });
    }
  } catch (err) {
    state.hydratingRepos = false;
    state.errorMessage = err instanceof Error ? err.message : String(err);
    renderAll({ preserveDiffScroll: false });
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

async function boot(): Promise<void> {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  const caps = app.getHostCapabilities();
  state.canUpdateContext = Boolean(caps?.updateModelContext);
}

renderAll({ preserveDiffScroll: false });
void boot();
