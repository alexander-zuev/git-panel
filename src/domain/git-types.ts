export type DiffScope = "uncommitted" | "branch";

export type ViewMode = "tree" | "list";

export type GroupByMode = "staged-unstaged" | "tracked-untracked" | "none";

export type DiffStyle = "unified" | "split";

export type ChangeKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "conflicted"
  | "typechange";

export type SectionId = "staged" | "unstaged" | "tracked" | "untracked" | "all";

export type CheckState = "checked" | "unchecked" | "indeterminate";

export type DiffStat = {
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
};

export type StatusEntry = {
  readonly path: string;
  readonly origPath: string | null;
  readonly stagedKind: ChangeKind | null;
  readonly unstagedKind: ChangeKind | null;
  readonly stagedStat: DiffStat;
  readonly unstagedStat: DiffStat;
  readonly tracked: boolean;
  readonly conflicted: boolean;
  readonly submodule: boolean;
};

export type BranchInfo = {
  readonly head: string;
  readonly detached: boolean;
  readonly unborn: boolean;
  readonly oid: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly mergeState: string | null;
};

export type SectionFileItem = {
  readonly key: string;
  readonly section: SectionId;
  readonly path: string;
  readonly origPath: string | null;
  readonly fileName: string;
  readonly dirPath: string;
  readonly kind: ChangeKind;
  readonly stat: DiffStat;
  readonly checkState: CheckState;
  readonly partiallyStaged: boolean;
  readonly conflicted: boolean;
  readonly tracked: boolean;
};

export type FolderTreeNode = {
  readonly _tag: "Folder";
  readonly id: string;
  readonly name: string;
  readonly fullPath: string;
  readonly section: SectionId;
  readonly depth: number;
  readonly children: ReadonlyArray<TreeNode>;
  readonly filePaths: ReadonlyArray<string>;
  readonly fileCount: number;
  readonly added: number;
  readonly removed: number;
  readonly checkState: CheckState;
};

export type FileTreeNode = {
  readonly _tag: "File";
  readonly id: string;
  readonly item: SectionFileItem;
  readonly depth: number;
};

export type TreeNode = FolderTreeNode | FileTreeNode;

export type SectionGroup = {
  readonly id: SectionId;
  readonly label: string;
  readonly emptyLabel: string;
  readonly fileCount: number;
  readonly added: number;
  readonly removed: number;
  readonly checkState: CheckState;
  readonly filePaths: ReadonlyArray<string>;
  readonly nodes: ReadonlyArray<TreeNode>;
};

export type DiffLine = {
  readonly kind: "context" | "add" | "del" | "meta";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
};

export type DiffHunk = {
  readonly id: string;
  readonly header: string;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: ReadonlyArray<DiffLine>;
  readonly patch: string;
};

export type DiffSectionKind = "staged" | "unstaged" | "branch";

export type FileDiff = {
  readonly key: string;
  readonly path: string;
  readonly origPath: string | null;
  readonly section: DiffSectionKind;
  readonly kind: ChangeKind;
  readonly binary: boolean;
  readonly truncated: boolean;
  readonly totalLines: number;
  readonly added: number;
  readonly removed: number;
  readonly hunks: ReadonlyArray<DiffHunk>;
  readonly message: string | null;
};

export type RepoDescriptor = {
  readonly path: string;
  readonly name: string;
  readonly projectName: string;
  readonly branch: string;
  readonly isWorktree: boolean;
  readonly isWorkspaceRoot: boolean;
  readonly active: boolean;
  readonly changedCount: number;
  readonly stagedCount: number;
  readonly lastModifiedMs: number;
  readonly lastActivityMs: number;
};

export type CommitSummary = {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly author: string;
  readonly relativeDate: string;
  readonly refs: ReadonlyArray<string>;
};

export type ProjectDiffsResponse = {
  readonly diffs: ReadonlyArray<FileDiff>;
  readonly totalDiffFiles: number;
  readonly omittedFiles: number;
};

export type UiPrefs = {
  readonly view: ViewMode;
  readonly groupBy: GroupByMode;
  readonly diffStyle: DiffStyle;
  readonly scope: DiffScope;
  readonly activeRepo: string | null;
  readonly baseBranch: string | null;
  readonly collapsedSections: ReadonlyArray<string>;
  readonly collapsedDirs: ReadonlyArray<string>;
  readonly recentRepos: Readonly<Record<string, number>>;
  readonly commitDrafts: Readonly<Record<string, string>>;
};

export type RepoStatusPayload = {
  readonly repoPath: string;
  readonly repoName: string;
  readonly scope: DiffScope;
  readonly baseBranch: string | null;
  readonly baseBranches: ReadonlyArray<string>;
  readonly branch: BranchInfo;
  readonly entries: ReadonlyArray<StatusEntry>;
  readonly totalFiles: number;
  readonly totalAdded: number;
  readonly totalRemoved: number;
  readonly hasStaged: boolean;
  readonly hasUnstaged: boolean;
  readonly hasTrackedChanges: boolean;
  readonly lastCommitSubject: string | null;
  readonly untrackedStatsSkipped: number;
};

export const ZERO_STAT: DiffStat = {
  added: 0,
  removed: 0,
  binary: false,
};

export const DEFAULT_PREFS: UiPrefs = {
  view: "tree",
  groupBy: "staged-unstaged",
  diffStyle: "unified",
  scope: "uncommitted",
  activeRepo: null,
  baseBranch: null,
  collapsedSections: [],
  collapsedDirs: [],
  recentRepos: {},
  commitDrafts: {},
};

export function casesHandled(value: never): never {
  throw new Error(`Unhandled case: ${String(value)}`);
}
