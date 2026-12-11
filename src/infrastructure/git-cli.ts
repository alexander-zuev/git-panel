import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  ZERO_STAT,
  type ChangeKind,
  type DiffScope,
  type DiffSectionKind,
  type DiffStat,
  type FileDiff,
  type ProjectDiffsResponse,
  type RepoDescriptor,
  type RepoStatusPayload,
  type StatusEntry,
} from "../domain/git-types.ts";
import { buildUntrackedFileDiff, parseUnifiedDiff } from "../domain/parse-diff.ts";
import {
  mergeStatusWithStats,
  parseBranchNameStatusZ,
  parseNumstatZ,
  parsePorcelainV2,
} from "../domain/parse-status.ts";
import { parseWorktreeListPorcelain } from "../domain/parse-worktree.ts";
import { groupAndSortRepos } from "../domain/repo-sort.ts";

const execFileAsync = promisify(execFile);

const EMPTY_TREE_OID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const UNTRACKED_STAT_MAX_BYTES = 512 * 1024;
const UNTRACKED_DIFF_MAX_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_STAT_FILES = 150;
const MAX_FINGERPRINT_STAT_FILES = 250;
const DIFF_SAFE_CONFIG = [
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "core.quotepath=false",
] as const;
const DEFAULT_SCAN_SUBDIRS = ["projects", "code", "dev", "src", "workspace"] as const;

export class GitCommandError extends Error {
  readonly _tag = "GitCommandError" as const;
  readonly command: ReadonlyArray<string>;
  readonly repoPath: string;
  readonly stderr: string;
  override readonly cause: unknown;

  constructor(
    command: ReadonlyArray<string>,
    repoPath: string,
    stderr: string,
    cause: unknown,
  ) {
    super(`git ${command.join(" ")} failed in ${repoPath}: ${stderr.trim() || "unknown error"}`);
    this.command = command;
    this.repoPath = repoPath;
    this.stderr = stderr;
    this.cause = cause;
  }
}

export class RepoNotFoundError extends Error {
  readonly _tag = "RepoNotFoundError" as const;
  readonly targetPath: string;
  override readonly cause: unknown;

  constructor(targetPath: string, cause?: unknown) {
    super(`Not a Git repository: ${targetPath}`);
    this.targetPath = targetPath;
    this.cause = cause;
  }
}

export class InvalidRepoPathError extends Error {
  readonly _tag = "InvalidRepoPathError" as const;
  readonly unsafePath: string;

  constructor(unsafePath: string) {
    super(`Path escapes repository root: ${unsafePath}`);
    this.unsafePath = unsafePath;
  }
}

export class InvalidGitRefError extends Error {
  readonly _tag = "InvalidGitRefError" as const;
  readonly unsafeRef: string;

  constructor(unsafeRef: string) {
    super(`Invalid Git ref: ${unsafeRef}`);
    this.unsafeRef = unsafeRef;
  }
}

function isSafeGitRef(ref: string): boolean {
  return (
    ref.length > 0 &&
    !ref.startsWith("-") &&
    !/[\x00-\x20\x7f]/.test(ref) &&
    !ref.includes("..") &&
    !ref.includes("@{")
  );
}

async function runGit(repoPath: string, args: ReadonlyArray<string>): Promise<string> {
  try {
    const result = await execFileAsync("git", [...args], {
      cwd: repoPath,
      maxBuffer: MAX_BUFFER_BYTES,
      timeout: 20_000,
      encoding: "utf8",
      env: {
        ...process.env,
        LC_ALL: "C",
        GIT_OPTIONAL_LOCKS: "0",
      },
    });
    return result.stdout;
  } catch (err) {
    const stderr =
      typeof err === "object" && err !== null && "stderr" in err && typeof err.stderr === "string"
        ? err.stderr
        : "";
    throw new GitCommandError(args, repoPath, stderr, err);
  }
}

async function resolveRepoDirs(
  candidatePath: string,
): Promise<{ readonly root: string; readonly gitDir: string }> {
  const expanded =
    candidatePath.startsWith("~/") || candidatePath.startsWith("~\\")
      ? join(homedir(), candidatePath.slice(2))
      : candidatePath;
  const absolute = resolve(expanded);
  try {
    const out = await runGit(absolute, ["rev-parse", "--show-toplevel", "--git-dir"]);
    const lines = out.trim().split(/\r?\n/);
    const rawRoot = lines[0]?.trim() ?? "";
    const rawGitDir = lines[1]?.trim() ?? "";
    if (!rawRoot) {
      throw new RepoNotFoundError(candidatePath);
    }
    const root = resolve(rawRoot);
    const gitDir = rawGitDir ? resolve(absolute, rawGitDir) : join(root, ".git");
    return { root, gitDir };
  } catch (err) {
    if (err instanceof RepoNotFoundError) {
      throw err;
    }
    throw new RepoNotFoundError(candidatePath, err);
  }
}

/**
 * Resolves any directory inside a Git repository or worktree to its top-level root.
 */
export async function resolveRepoRoot(candidatePath: string): Promise<string> {
  const { root } = await resolveRepoDirs(candidatePath);
  return root;
}

async function resolveSafeFilePath(repoRoot: string, repoRelativePath: string): Promise<string> {
  const realRoot = await realpath(repoRoot);
  const candidate = resolve(realRoot, repoRelativePath);
  const rel = relative(realRoot, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new InvalidRepoPathError(repoRelativePath);
  }
  return candidate;
}

async function detectMergeStateFromGitDir(gitDir: string): Promise<string | null> {
  const checks: ReadonlyArray<readonly [string, string]> = [
    ["MERGE_HEAD", "MERGING"],
    ["REBASE_HEAD", "REBASING"],
    ["rebase-merge", "REBASING"],
    ["rebase-apply", "REBASING"],
    ["CHERRY_PICK_HEAD", "CHERRY-PICKING"],
    ["REVERT_HEAD", "REVERTING"],
  ];
  for (const [marker, label] of checks) {
    try {
      await stat(join(gitDir, marker));
      return label;
    } catch {
      // Marker not present.
    }
  }
  return null;
}

async function readLastCommitSubject(repoRoot: string, unborn: boolean): Promise<string | null> {
  if (unborn) {
    return null;
  }
  try {
    const out = await runGit(repoRoot, ["log", "-1", "--format=%B"]);
    const trimmed = out.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

async function computeUntrackedStat(repoRoot: string, filePath: string): Promise<DiffStat> {
  try {
    const fullPath = await resolveSafeFilePath(repoRoot, filePath);
    const info = await stat(fullPath);
    if (!info.isFile()) {
      return ZERO_STAT;
    }
    const bytesToRead = Math.min(info.size, UNTRACKED_STAT_MAX_BYTES);
    if (bytesToRead === 0) {
      return ZERO_STAT;
    }
    const handle = await open(fullPath, "r");
    try {
      const buf = Buffer.allocUnsafe(bytesToRead);
      const { bytesRead } = await handle.read(buf, 0, bytesToRead, 0);
      const slice = buf.subarray(0, bytesRead);
      const sample = Math.min(bytesRead, 8192);
      for (let i = 0; i < sample; i += 1) {
        if (slice[i] === 0) {
          return { added: 0, removed: 0, binary: true };
        }
      }
      let lines = 0;
      for (let i = 0; i < bytesRead; i += 1) {
        if (slice[i] === 10) {
          lines += 1;
        }
      }
      if (bytesRead > 0 && slice[bytesRead - 1] !== 10) {
        lines += 1;
      }
      return { added: lines, removed: 0, binary: false };
    } finally {
      await handle.close();
    }
  } catch {
    return ZERO_STAT;
  }
}

async function listBaseBranchCandidates(repoRoot: string, currentHead: string): Promise<ReadonlyArray<string>> {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (ref: string): void => {
    const cleaned = ref.trim();
    if (isSafeGitRef(cleaned) && cleaned !== currentHead && !seen.has(cleaned)) {
      seen.add(cleaned);
      candidates.push(cleaned);
    }
  };

  const [originHeadRes, refsRes] = await Promise.allSettled([
    runGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
    runGit(repoRoot, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:short)",
      "refs/heads",
      "refs/remotes/origin",
    ]),
  ]);

  if (originHeadRes.status === "fulfilled") {
    const originHead = originHeadRes.value.trim();
    const stripped = originHead.replace(/^origin\//, "");
    pushUnique(stripped);
    pushUnique(originHead);
  }

  const allRefs =
    refsRes.status === "fulfilled"
      ? refsRes.value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && line !== "origin/HEAD")
      : [];
  const refSet = new Set(allRefs);

  for (const common of ["main", "master", "develop", "origin/main", "origin/master"]) {
    if (refSet.has(common)) {
      pushUnique(common);
    }
  }

  for (const ref of allRefs) {
    if (!ref.startsWith("origin/")) {
      pushUnique(ref);
      if (candidates.length >= 16) {
        break;
      }
    }
  }

  return candidates;
}

export async function getRepoStatus(
  repoPath: string,
  scope: DiffScope,
  requestedBaseBranch: string | null = null,
): Promise<RepoStatusPayload> {
  const { root, gitDir } = await resolveRepoDirs(repoPath);
  const [porcelainRaw, mergeState] = await Promise.all([
    runGit(root, ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]),
    detectMergeStateFromGitDir(gitDir),
  ]);

  const parsed = parsePorcelainV2(porcelainRaw, mergeState);
  const [baseBranches, lastCommitSubject] = await Promise.all([
    listBaseBranchCandidates(root, parsed.branch.head),
    readLastCommitSubject(root, parsed.branch.unborn),
  ]);

  let entries: ReadonlyArray<StatusEntry>;
  let resolvedBase: string | null = null;
  let untrackedStatsSkipped = 0;

  if (scope === "branch") {
    resolvedBase =
      requestedBaseBranch && baseBranches.includes(requestedBaseBranch)
        ? requestedBaseBranch
        : (baseBranches[0] ?? null);

    if (resolvedBase && !parsed.branch.unborn) {
      if (!isSafeGitRef(resolvedBase)) {
        throw new InvalidGitRefError(resolvedBase);
      }
      const range = `${resolvedBase}...HEAD`;
      const [nameStatusRaw, numstatRaw] = await Promise.all([
        runGit(root, ["diff", "--name-status", "-z", range, "--"]),
        runGit(root, ["diff", "--numstat", "-z", range, "--"]),
      ]);
      const branchStats = parseNumstatZ(numstatRaw);
      entries = parseBranchNameStatusZ(nameStatusRaw, branchStats);
    } else {
      entries = [];
    }
  } else {
    const stagedDiffArgs = parsed.branch.unborn
      ? ["diff", "--cached", "--numstat", "-z", EMPTY_TREE_OID]
      : ["diff", "--cached", "--numstat", "-z"];

    const [stagedNumstatRaw, unstagedNumstatRaw] = await Promise.all([
      runGit(root, stagedDiffArgs),
      runGit(root, ["diff", "--numstat", "-z"]),
    ]);

    const stagedStats = parseNumstatZ(stagedNumstatRaw);
    const unstagedStats = parseNumstatZ(unstagedNumstatRaw);

    // Cap untracked file stat reads so massive untracked dirs (e.g. 7k assets) stay instant.
    const untrackedPaths = parsed.entries.filter((e) => !e.tracked).map((e) => e.path);
    const untrackedToRead = untrackedPaths.slice(0, MAX_UNTRACKED_STAT_FILES);
    untrackedStatsSkipped = Math.max(0, untrackedPaths.length - untrackedToRead.length);

    const untrackedStats = new Map<string, DiffStat>();
    const computed = await Promise.all(
      untrackedToRead.map(async (p) => [p, await computeUntrackedStat(root, p)] as const),
    );
    for (const [p, st] of computed) {
      untrackedStats.set(p, st);
    }

    entries = mergeStatusWithStats(parsed.entries, stagedStats, unstagedStats, untrackedStats);
  }

  let totalAdded = 0;
  let totalRemoved = 0;
  let hasStaged = false;
  let hasUnstaged = false;
  let hasTrackedChanges = false;

  for (const entry of entries) {
    totalAdded += entry.stagedStat.added + entry.unstagedStat.added;
    totalRemoved += entry.stagedStat.removed + entry.unstagedStat.removed;
    if (entry.stagedKind !== null) {
      hasStaged = true;
    }
    if (entry.unstagedKind !== null) {
      hasUnstaged = true;
    }
    if (entry.tracked) {
      hasTrackedChanges = true;
    }
  }

  return {
    repoPath: root,
    repoName: basename(root),
    scope,
    baseBranch: resolvedBase,
    baseBranches,
    branch: parsed.branch,
    entries,
    totalFiles: entries.length,
    totalAdded,
    totalRemoved,
    hasStaged,
    hasUnstaged,
    hasTrackedChanges,
    lastCommitSubject,
    untrackedStatsSkipped,
  };
}

export type GetDiffsOptions = {
  readonly scope: DiffScope;
  readonly baseBranch: string | null;
  readonly section?: DiffSectionKind | "all";
  readonly paths?: ReadonlyArray<string>;
  readonly includePaths?: ReadonlyArray<string>;
  readonly maxLinesPerFile: number;
  readonly maxFiles?: number;
};

function selectEntriesWithBudget<T extends { readonly path: string }>(
  entries: ReadonlyArray<T>,
  budget: number,
  includeSet: ReadonlySet<string> | null,
): ReadonlyArray<T> {
  if (entries.length <= budget) {
    return entries;
  }
  const selected: T[] = [];
  const chosenPaths = new Set<string>();
  // Keep explicitly viewed or open-tab files first so active diffs never vanish on refresh.
  if (includeSet && includeSet.size > 0) {
    for (const entry of entries) {
      if (includeSet.has(entry.path)) {
        selected.push(entry);
        chosenPaths.add(entry.path);
      }
    }
  }
  for (const entry of entries) {
    if (selected.length >= budget) {
      break;
    }
    if (!chosenPaths.has(entry.path)) {
      selected.push(entry);
      chosenPaths.add(entry.path);
    }
  }
  return selected;
}

function selectUnstagedWithBudget<T extends { readonly path: string }>(
  trackedEntries: ReadonlyArray<T>,
  untrackedEntries: ReadonlyArray<T>,
  budget: number,
  includeSet: ReadonlySet<string> | null,
): {
  readonly trackedSelected: ReadonlyArray<T>;
  readonly untrackedSelected: ReadonlyArray<T>;
} {
  if (trackedEntries.length + untrackedEntries.length <= budget) {
    return { trackedSelected: trackedEntries, untrackedSelected: untrackedEntries };
  }
  const trackedSelected: T[] = [];
  const untrackedSelected: T[] = [];
  const chosenTracked = new Set<string>();
  const chosenUntracked = new Set<string>();

  if (includeSet && includeSet.size > 0) {
    for (const entry of trackedEntries) {
      if (includeSet.has(entry.path)) {
        trackedSelected.push(entry);
        chosenTracked.add(entry.path);
      }
    }
    for (const entry of untrackedEntries) {
      if (includeSet.has(entry.path)) {
        untrackedSelected.push(entry);
        chosenUntracked.add(entry.path);
      }
    }
  }

  let used = trackedSelected.length + untrackedSelected.length;
  for (const entry of trackedEntries) {
    if (used >= budget) {
      break;
    }
    if (!chosenTracked.has(entry.path)) {
      trackedSelected.push(entry);
      chosenTracked.add(entry.path);
      used += 1;
    }
  }
  for (const entry of untrackedEntries) {
    if (used >= budget) {
      break;
    }
    if (!chosenUntracked.has(entry.path)) {
      untrackedSelected.push(entry);
      chosenUntracked.add(entry.path);
      used += 1;
    }
  }

  return { trackedSelected, untrackedSelected };
}

export async function getProjectDiffs(
  repoPath: string,
  options: GetDiffsOptions,
): Promise<ProjectDiffsResponse> {
  const root = await resolveRepoRoot(repoPath);
  const explicitPaths = options.paths && options.paths.length > 0 ? options.paths : null;
  const includeSet =
    options.includePaths && options.includePaths.length > 0 ? new Set(options.includePaths) : null;
  const maxFiles = explicitPaths ? Number.POSITIVE_INFINITY : (options.maxFiles ?? 50);

  if (options.scope === "branch") {
    const porcelainRaw = await runGit(root, [
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--untracked-files=no",
    ]);
    const parsedBranch = parsePorcelainV2(porcelainRaw);
    if (parsedBranch.branch.unborn) {
      return { diffs: [], totalDiffFiles: 0, omittedFiles: 0 };
    }

    let resolvedBase = options.baseBranch;
    if (resolvedBase && !isSafeGitRef(resolvedBase)) {
      throw new InvalidGitRefError(resolvedBase);
    }
    if (!resolvedBase) {
      const baseBranches = await listBaseBranchCandidates(root, parsedBranch.branch.head);
      resolvedBase = baseBranches[0] ?? null;
    }
    if (!resolvedBase) {
      return { diffs: [], totalDiffFiles: 0, omittedFiles: 0 };
    }
    if (!isSafeGitRef(resolvedBase)) {
      throw new InvalidGitRefError(resolvedBase);
    }

    const nameStatusRaw = await runGit(root, [
      "diff",
      "--name-status",
      "-z",
      `${resolvedBase}...HEAD`,
      "--",
    ]);
    const branchEntries = parseBranchNameStatusZ(nameStatusRaw, new Map());
    const kindByPath = new Map<string, ChangeKind>();
    for (const e of branchEntries) {
      kindByPath.set(e.path, e.unstagedKind ?? e.stagedKind ?? "modified");
    }

    const targetPaths =
      explicitPaths ??
      selectEntriesWithBudget(branchEntries, maxFiles, includeSet).map((e) => e.path);
    const totalDiffFiles = explicitPaths ? explicitPaths.length : branchEntries.length;
    if (targetPaths.length === 0) {
      return { diffs: [], totalDiffFiles, omittedFiles: 0 };
    }
    const raw = await runGit(root, [
      ...DIFF_SAFE_CONFIG,
      "diff",
      "--no-color",
      "--unified=3",
      "--no-ext-diff",
      `${resolvedBase}...HEAD`,
      "--",
      ...targetPaths,
    ]);
    const diffs = parseUnifiedDiff(raw, {
      section: "branch",
      maxLinesPerFile: options.maxLinesPerFile,
      kindByPath,
    });
    return {
      diffs,
      totalDiffFiles,
      omittedFiles: Math.max(0, totalDiffFiles - targetPaths.length),
    };
  }

  // Lightweight porcelain-only status avoids repeating numstat, ref scans, and untracked file reads.
  const porcelainRaw = await runGit(root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    "--untracked-files=all",
  ]);
  const parsed = parsePorcelainV2(porcelainRaw);

  const wanted = options.section ?? "all";
  const pathFilter = explicitPaths ? new Set(explicitPaths) : null;

  const stagedEntries =
    wanted === "all" || wanted === "staged"
      ? parsed.entries.filter((e) => e.stagedKind !== null && (!pathFilter || pathFilter.has(e.path)))
      : [];
  const trackedUnstagedEntries =
    wanted === "all" || wanted === "unstaged"
      ? parsed.entries.filter(
          (e) => e.tracked && e.unstagedKind !== null && (!pathFilter || pathFilter.has(e.path)),
        )
      : [];
  const untrackedEntries =
    wanted === "all" || wanted === "unstaged"
      ? parsed.entries.filter((e) => !e.tracked && (!pathFilter || pathFilter.has(e.path)))
      : [];

  const totalDiffFiles =
    stagedEntries.length + trackedUnstagedEntries.length + untrackedEntries.length;

  // Give staged and unstaged independent budgets so staging files never starves Unstaged Changes.
  const stagedSelected = selectEntriesWithBudget(stagedEntries, maxFiles, includeSet);
  const {
    trackedSelected: trackedUnstagedSelected,
    untrackedSelected,
  } = selectUnstagedWithBudget(trackedUnstagedEntries, untrackedEntries, maxFiles, includeSet);

  const diffs: FileDiff[] = [];

  if (stagedSelected.length > 0) {
    const stagedPaths = stagedSelected.map((e) => e.path);
    const stagedArgs = parsed.branch.unborn
      ? [
          ...DIFF_SAFE_CONFIG,
          "diff",
          "--cached",
          "--no-color",
          "--unified=3",
          "--no-ext-diff",
          EMPTY_TREE_OID,
          "--",
          ...stagedPaths,
        ]
      : [
          ...DIFF_SAFE_CONFIG,
          "diff",
          "--cached",
          "--no-color",
          "--unified=3",
          "--no-ext-diff",
          "--",
          ...stagedPaths,
        ];
    const stagedRaw = await runGit(root, stagedArgs);
    const stagedKindMap = new Map<string, ChangeKind>();
    for (const e of stagedSelected) {
      if (e.stagedKind) {
        stagedKindMap.set(e.path, e.stagedKind);
      }
    }
    diffs.push(
      ...parseUnifiedDiff(stagedRaw, {
        section: "staged",
        maxLinesPerFile: options.maxLinesPerFile,
        kindByPath: stagedKindMap,
      }),
    );
  }

  if (trackedUnstagedSelected.length > 0) {
    const unstagedPaths = trackedUnstagedSelected.map((e) => e.path);
    const unstagedRaw = await runGit(root, [
      ...DIFF_SAFE_CONFIG,
      "diff",
      "--no-color",
      "--unified=3",
      "--no-ext-diff",
      "--",
      ...unstagedPaths,
    ]);
    const unstagedKindMap = new Map<string, ChangeKind>();
    for (const e of trackedUnstagedSelected) {
      if (e.unstagedKind) {
        unstagedKindMap.set(e.path, e.conflicted ? "conflicted" : e.unstagedKind);
      }
    }
    diffs.push(
      ...parseUnifiedDiff(unstagedRaw, {
        section: "unstaged",
        maxLinesPerFile: options.maxLinesPerFile,
        kindByPath: unstagedKindMap,
      }),
    );
  }

  if (untrackedSelected.length > 0) {
    const untrackedDiffs = await Promise.all(
      untrackedSelected.map(async (entry): Promise<FileDiff> => {
        try {
          const fullPath = await resolveSafeFilePath(root, entry.path);
          const info = await stat(fullPath);
          if (info.size > UNTRACKED_DIFF_MAX_BYTES) {
            return {
              key: `unstaged:${entry.path}`,
              path: entry.path,
              origPath: null,
              section: "unstaged",
              kind: "untracked",
              binary: false,
              truncated: true,
              totalLines: 0,
              added: 0,
              removed: 0,
              hunks: [],
              message: `Untracked file too large to inline (${info.size.toLocaleString()} bytes)`,
            };
          }
          const content = await readFile(fullPath);
          return buildUntrackedFileDiff(entry.path, content, options.maxLinesPerFile);
        } catch {
          return {
            key: `unstaged:${entry.path}`,
            path: entry.path,
            origPath: null,
            section: "unstaged",
            kind: "untracked",
            binary: false,
            truncated: false,
            totalLines: 0,
            added: 0,
            removed: 0,
            hunks: [],
            message: "Unable to read untracked file",
          };
        }
      }),
    );
    diffs.push(...untrackedDiffs);
  }

  const selectedCount =
    stagedSelected.length + trackedUnstagedSelected.length + untrackedSelected.length;

  return {
    diffs,
    totalDiffFiles,
    omittedFiles: Math.max(0, totalDiffFiles - selectedCount),
  };
}

export async function stagePaths(repoPath: string, paths: ReadonlyArray<string>): Promise<void> {
  const root = await resolveRepoRoot(repoPath);
  if (paths.length === 0) {
    await runGit(root, ["add", "-A"]);
    return;
  }
  await runGit(root, ["add", "--", ...paths]);
}

export async function unstagePaths(repoPath: string, paths: ReadonlyArray<string>): Promise<void> {
  const root = await resolveRepoRoot(repoPath);
  let hasHead = true;
  try {
    await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  } catch {
    hasHead = false;
  }

  // Expand staged renames so both origPath and newPath are restored in the index.
  let expandedPaths = [...paths];
  if (paths.length > 0) {
    const porcelainRaw = await runGit(root, ["status", "--porcelain=v2", "-z", "--untracked-files=no"]);
    const parsed = parsePorcelainV2(porcelainRaw);
    const requested = new Set(paths);
    const withOrigins = new Set(paths);
    for (const entry of parsed.entries) {
      if (requested.has(entry.path) && entry.origPath) {
        withOrigins.add(entry.origPath);
      }
    }
    expandedPaths = [...withOrigins];
  }

  if (!hasHead) {
    if (expandedPaths.length === 0) {
      await runGit(root, ["rm", "--cached", "-r", "--ignore-unmatch", "."]);
    } else {
      await runGit(root, ["rm", "--cached", "-r", "--ignore-unmatch", "--", ...expandedPaths]);
    }
    return;
  }

  if (expandedPaths.length === 0) {
    await runGit(root, ["restore", "--staged", "."]);
    return;
  }
  await runGit(root, ["restore", "--staged", "--", ...expandedPaths]);
}

export async function applyHunkPatch(
  repoPath: string,
  patch: string,
  direction: "stage" | "unstage" | "discard",
): Promise<void> {
  const root = await resolveRepoRoot(repoPath);
  const dir = await mkdtemp(join(tmpdir(), "git-panel-patch-"));
  const patchFile = join(dir, "hunk.patch");
  try {
    await writeFile(patchFile, patch, "utf8");
    const args =
      direction === "discard"
        ? ["apply", "--reverse", "--whitespace=nowarn", patchFile]
        : direction === "unstage"
          ? ["apply", "--cached", "--reverse", "--whitespace=nowarn", patchFile]
          : ["apply", "--cached", "--whitespace=nowarn", patchFile];
    await runGit(root, args);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function restorePaths(
  repoPath: string,
  paths: ReadonlyArray<string>,
  options: { readonly includeUntracked: boolean },
): Promise<void> {
  const root = await resolveRepoRoot(repoPath);
  const porcelainRaw = await runGit(root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--untracked-files=all",
  ]);
  const parsed = parsePorcelainV2(porcelainRaw);
  const targetSet = paths.length > 0 ? new Set(paths) : null;

  const trackedTargets: string[] = [];
  const untrackedTargets: string[] = [];

  for (const entry of parsed.entries) {
    if (targetSet && !targetSet.has(entry.path)) {
      continue;
    }
    if (entry.tracked) {
      // Only restore files that actually have unstaged working-tree edits;
      // staged-only deletions (D ) or newly staged files (A ) are not in the worktree diff.
      if (entry.unstagedKind !== null) {
        trackedTargets.push(entry.path);
      }
    } else if (options.includeUntracked) {
      untrackedTargets.push(entry.path);
    }
  }

  if (trackedTargets.length > 0) {
    await runGit(root, ["restore", "--worktree", "--", ...trackedTargets]);
  }

  for (const relPath of untrackedTargets) {
    const safeFull = await resolveSafeFilePath(root, relPath);
    await rm(safeFull, { force: true });
  }
}

export async function commitChanges(
  repoPath: string,
  message: string,
  options: { readonly amend: boolean; readonly stageAllTracked?: boolean },
): Promise<string> {
  const root = await resolveRepoRoot(repoPath);
  const trimmed = message.trim();
  const args = ["commit"];
  if (options.stageAllTracked) {
    args.push("--all");
  }
  if (options.amend) {
    args.push("--amend");
    if (trimmed.length === 0) {
      args.push("--no-edit");
    } else {
      args.push("-m", trimmed);
    }
  } else {
    args.push("-m", trimmed);
  }
  const out = await runGit(root, args);
  return out.trim();
}

/**
 * Computes a fast fingerprint of HEAD, index status, and dirty worktree file
 * metadata (mtime + size) so saves to already-modified files trigger auto-refresh.
 */
export async function getRepoFingerprint(repoPath: string): Promise<string> {
  const root = await resolveRepoRoot(repoPath);
  const statusRaw = await runGit(root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    "--untracked-files=all",
  ]);
  const parsed = parsePorcelainV2(statusRaw);

  const trackedDirty: string[] = [];
  const untracked: string[] = [];
  for (const entry of parsed.entries) {
    if (entry.tracked && entry.unstagedKind !== null) {
      trackedDirty.push(entry.path);
    } else if (!entry.tracked) {
      untracked.push(entry.path);
    }
  }

  const statTargets = [...trackedDirty, ...untracked].slice(0, MAX_FINGERPRINT_STAT_FILES);
  const statTokens = await Promise.all(
    statTargets.map(async (relPath) => {
      try {
        const info = await lstat(join(root, relPath));
        return `${relPath}:${info.mtimeMs}:${info.size}`;
      } catch {
        return `${relPath}:missing`;
      }
    }),
  );

  const hash = createHash("sha1").update(statusRaw);
  for (const tok of statTokens) {
    hash.update("\0");
    hash.update(tok);
  }
  return hash.digest("hex").slice(0, 16);
}

async function resolveScanDirs(extraScanDirs: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
  const dirs = new Set<string>();
  const home = homedir();

  for (const dir of extraScanDirs) {
    const expanded =
      dir.startsWith("~/") || dir.startsWith("~\\") ? join(home, dir.slice(2)) : dir;
    dirs.add(resolve(expanded));
  }

  for (const sub of DEFAULT_SCAN_SUBDIRS) {
    dirs.add(join(home, sub));
  }

  const existing: string[] = [];
  for (const d of dirs) {
    try {
      const info = await stat(d);
      if (info.isDirectory()) {
        existing.push(d);
      }
    } catch {
      // Directory does not exist.
    }
  }
  return existing;
}

async function resolveGitDirFast(wtPath: string, isWorktreeFile: boolean): Promise<string> {
  const dotGit = join(wtPath, ".git");
  if (!isWorktreeFile) {
    return dotGit;
  }
  try {
    const content = await readFile(dotGit, "utf8");
    const match = /^gitdir:\s*(.+)$/m.exec(content);
    if (match?.[1]) {
      return resolve(wtPath, match[1].trim());
    }
  } catch {
    // Fall back to .git path.
  }
  return dotGit;
}

async function mapWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await fn(item);
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function inspectWorktreeActivity(
  wtPath: string,
  isWorktreeFile: boolean,
): Promise<{
  readonly changedCount: number;
  readonly stagedCount: number;
  readonly gitActivityMs: number;
}> {
  let changedCount = 0;
  let stagedCount = 0;
  let gitActivityMs = 0;

  try {
    const [statusRaw, gitDir] = await Promise.all([
      runGit(wtPath, ["status", "--porcelain=v2", "-z", "--untracked-files=normal"]),
      resolveGitDirFast(wtPath, isWorktreeFile),
    ]);

    const parsed = parsePorcelainV2(statusRaw);
    changedCount = parsed.entries.length;
    for (const entry of parsed.entries) {
      if (entry.stagedKind !== null) {
        stagedCount += 1;
      }
    }

    for (const marker of ["index", "HEAD", "FETCH_HEAD", "COMMIT_EDITMSG"]) {
      try {
        const info = await stat(join(gitDir, marker));
        gitActivityMs = Math.max(gitActivityMs, info.mtimeMs);
      } catch {
        // Optional git metadata file absent.
      }
    }
  } catch {
    // Fall back to zeroed activity if git status fails.
  }

  return { changedCount, stagedCount, gitActivityMs };
}

async function inspectRepoWithWorktrees(
  repoDir: string,
  workspaceRootSet: ReadonlySet<string>,
  recentRepos: Readonly<Record<string, number>>,
): Promise<ReadonlyArray<RepoDescriptor>> {
  try {
    await stat(join(repoDir, ".git"));
    const baseProject = basename(repoDir);
    const out = await runGit(repoDir, ["worktree", "list", "--porcelain"]);
    const worktrees = parseWorktreeListPorcelain(out);

    const mainWorktreePath = worktrees[0]?.path ? resolve(worktrees[0].path) : resolve(repoDir);
    const mainProjectName = basename(mainWorktreePath);

    const validWorktrees = worktrees.filter((wt) => !wt.prunable && !wt.bare);
    const descriptors = await mapWithConcurrency(
      validWorktrees,
      6,
      async (wt): Promise<RepoDescriptor | null> => {
        try {
          const wtPath = resolve(wt.path);
          const [wtStat, wtGitStat] = await Promise.all([
            stat(wtPath),
            stat(join(wtPath, ".git")),
          ]);
          const isWorktree = wtPath !== mainWorktreePath || wtGitStat.isFile();
          const activity = await inspectWorktreeActivity(wtPath, wtGitStat.isFile());
          const isWorkspaceRoot = workspaceRootSet.has(wtPath);
          const recentMs = recentRepos[wtPath] ?? 0;
          const lastModifiedMs = Math.max(wtStat.mtimeMs, wtGitStat.mtimeMs);
          const lastActivityMs = Math.max(recentMs, activity.gitActivityMs, lastModifiedMs);
          const active = isWorkspaceRoot || activity.changedCount > 0;

          return {
            path: wtPath,
            name: basename(wtPath),
            projectName: mainProjectName || baseProject,
            branch: wt.branch,
            isWorktree,
            isWorkspaceRoot,
            active,
            changedCount: activity.changedCount,
            stagedCount: activity.stagedCount,
            lastModifiedMs,
            lastActivityMs,
          };
        } catch {
          return null;
        }
      },
    );

    return descriptors.filter((d): d is RepoDescriptor => d !== null);
  } catch {
    return [];
  }
}

export type DiscoverReposOptions = {
  readonly extraCandidates?: ReadonlyArray<string>;
  readonly workspaceRoots?: ReadonlyArray<string>;
  readonly extraScanDirs?: ReadonlyArray<string>;
  readonly recentRepos?: Readonly<Record<string, number>>;
};

/**
 * Discovers Git repositories and all linked worktrees (including nested
 * `.claude/worktrees/*`), classifying Active (workspace roots or uncommitted
 * changes) vs Inactive (clean) and sorting each group by recency.
 */
export async function discoverRepos(
  options: DiscoverReposOptions = {},
): Promise<ReadonlyArray<RepoDescriptor>> {
  const seedRepos = new Set<string>();
  const workspaceRootSet = new Set<string>();

  for (const ws of options.workspaceRoots ?? []) {
    try {
      const root = await resolveRepoRoot(ws);
      workspaceRootSet.add(root);
      seedRepos.add(root);
    } catch {
      // Skip non-repo workspace roots.
    }
  }

  for (const extra of options.extraCandidates ?? []) {
    try {
      seedRepos.add(await resolveRepoRoot(extra));
    } catch {
      // Skip non-repo paths.
    }
  }

  const scanDirs = await resolveScanDirs(options.extraScanDirs ?? []);
  for (const dir of scanDirs) {
    try {
      const dirents = await readdir(dir, { withFileTypes: true });
      for (const dirent of dirents) {
        if (!dirent.isDirectory() || dirent.name.startsWith(".")) {
          continue;
        }
        const candidate = join(dir, dirent.name);
        try {
          await stat(join(candidate, ".git"));
          seedRepos.add(candidate);
        } catch {
          // Not a git repo.
        }
      }
    } catch {
      // Unreadable scan root.
    }
  }

  const recentRepos = options.recentRepos ?? {};
  const nestedLists = await Promise.all(
    [...seedRepos].map((p) => inspectRepoWithWorktrees(p, workspaceRootSet, recentRepos)),
  );
  const byPath = new Map<string, RepoDescriptor>();
  for (const list of nestedLists) {
    for (const repo of list) {
      const existing = byPath.get(repo.path);
      if (!existing || repo.lastActivityMs > existing.lastActivityMs) {
        byPath.set(repo.path, repo);
      }
    }
  }

  return groupAndSortRepos([...byPath.values()]).ordered;
}
