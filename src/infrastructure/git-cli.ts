import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  ZERO_STAT,
  type ChangeKind,
  type CommitSummary,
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

/**
 * Resolves any directory inside a Git repository or worktree to its top-level root.
 */
export async function resolveRepoRoot(candidatePath: string): Promise<string> {
  const expanded = candidatePath.startsWith("~/")
    ? join(homedir(), candidatePath.slice(2))
    : candidatePath;
  const absolute = resolve(expanded);
  try {
    const out = await runGit(absolute, ["rev-parse", "--show-toplevel"]);
    const trimmed = out.trim();
    if (!trimmed) {
      throw new RepoNotFoundError(candidatePath);
    }
    return trimmed;
  } catch (err) {
    if (err instanceof RepoNotFoundError) {
      throw err;
    }
    throw new RepoNotFoundError(candidatePath, err);
  }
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

async function detectMergeState(repoRoot: string): Promise<string | null> {
  try {
    const gitDirOut = await runGit(repoRoot, ["rev-parse", "--git-dir"]);
    const gitDir = resolve(repoRoot, gitDirOut.trim());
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
  } catch {
    return null;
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
    if (cleaned && cleaned !== currentHead && !seen.has(cleaned)) {
      seen.add(cleaned);
      candidates.push(cleaned);
    }
  };

  try {
    const originHead = await runGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    const stripped = originHead.trim().replace(/^origin\//, "");
    pushUnique(stripped);
    pushUnique(originHead.trim());
  } catch {
    // No origin/HEAD configured.
  }

  for (const common of ["main", "master", "develop", "origin/main", "origin/master"]) {
    try {
      await runGit(repoRoot, ["rev-parse", "--verify", "--quiet", common]);
      pushUnique(common);
    } catch {
      // Branch ref does not exist.
    }
  }

  try {
    const branchOut = await runGit(repoRoot, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:short)",
      "refs/heads",
    ]);
    for (const line of branchOut.split("\n")) {
      pushUnique(line);
      if (candidates.length >= 16) {
        break;
      }
    }
  } catch {
    // Ignore ref enumeration failures on unborn repos.
  }

  return candidates;
}

export async function getRepoStatus(
  repoPath: string,
  scope: DiffScope,
  requestedBaseBranch: string | null = null,
): Promise<RepoStatusPayload> {
  const root = await resolveRepoRoot(repoPath);
  const [porcelainRaw, mergeState] = await Promise.all([
    runGit(root, ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]),
    detectMergeState(root),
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
      const range = `${resolvedBase}...HEAD`;
      const [nameStatusRaw, numstatRaw] = await Promise.all([
        runGit(root, ["diff", "--name-status", "-z", range]),
        runGit(root, ["diff", "--numstat", "-z", range]),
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
  readonly maxLinesPerFile: number;
  readonly maxFiles?: number;
};

export async function getProjectDiffs(
  repoPath: string,
  options: GetDiffsOptions,
): Promise<ProjectDiffsResponse> {
  const status = await getRepoStatus(repoPath, options.scope, options.baseBranch);
  const root = status.repoPath;
  const explicitPaths = options.paths && options.paths.length > 0 ? options.paths : null;
  const maxFiles = explicitPaths ? Number.POSITIVE_INFINITY : (options.maxFiles ?? 50);

  const kindByPath = new Map<string, ChangeKind>();
  for (const e of status.entries) {
    const kind = e.conflicted ? "conflicted" : (e.unstagedKind ?? e.stagedKind ?? "modified");
    kindByPath.set(e.path, kind);
  }

  if (options.scope === "branch") {
    if (!status.baseBranch || status.branch.unborn) {
      return { diffs: [], totalDiffFiles: 0, omittedFiles: 0 };
    }
    const targetPaths = explicitPaths ?? status.entries.slice(0, maxFiles).map((e) => e.path);
    const totalDiffFiles = explicitPaths ? explicitPaths.length : status.entries.length;
    if (targetPaths.length === 0) {
      return { diffs: [], totalDiffFiles, omittedFiles: 0 };
    }
    const raw = await runGit(root, [
      "diff",
      "--no-color",
      "--unified=3",
      "--no-ext-diff",
      `${status.baseBranch}...HEAD`,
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

  const wanted = options.section ?? "all";
  const pathFilter = explicitPaths ? new Set(explicitPaths) : null;

  const stagedEntries =
    wanted === "all" || wanted === "staged"
      ? status.entries.filter((e) => e.stagedKind !== null && (!pathFilter || pathFilter.has(e.path)))
      : [];
  const trackedUnstagedEntries =
    wanted === "all" || wanted === "unstaged"
      ? status.entries.filter(
          (e) => e.tracked && e.unstagedKind !== null && (!pathFilter || pathFilter.has(e.path)),
        )
      : [];
  const untrackedEntries =
    wanted === "all" || wanted === "unstaged"
      ? status.entries.filter((e) => !e.tracked && (!pathFilter || pathFilter.has(e.path)))
      : [];

  const totalDiffFiles =
    stagedEntries.length + trackedUnstagedEntries.length + untrackedEntries.length;

  // Budget prioritizes staged & tracked changes over huge untracked directories.
  let remaining = maxFiles;
  const stagedSelected = stagedEntries.slice(0, remaining);
  remaining = Math.max(0, remaining - stagedSelected.length);
  const trackedUnstagedSelected = trackedUnstagedEntries.slice(0, remaining);
  remaining = Math.max(0, remaining - trackedUnstagedSelected.length);
  const untrackedSelected = untrackedEntries.slice(0, remaining);

  const diffs: FileDiff[] = [];

  if (stagedSelected.length > 0) {
    const stagedPaths = stagedSelected.map((e) => e.path);
    const stagedArgs = status.branch.unborn
      ? ["diff", "--cached", "--no-color", "--unified=3", "--no-ext-diff", EMPTY_TREE_OID, "--", ...stagedPaths]
      : ["diff", "--cached", "--no-color", "--unified=3", "--no-ext-diff", "--", ...stagedPaths];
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
              totalLines: entry.unstagedStat.added,
              added: entry.unstagedStat.added,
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

export async function getCommitHistory(
  repoPath: string,
  limit = 50,
  query = "",
): Promise<ReadonlyArray<CommitSummary>> {
  const root = await resolveRepoRoot(repoPath);
  const args = [
    "log",
    `-${Math.max(1, Math.min(limit, 200))}`,
    "--format=%H%x1f%h%x1f%s%x1f%an%x1f%cr%x1f%D%x00",
  ];
  const trimmed = query.trim();
  if (trimmed.length > 0) {
    args.push(`--grep=${trimmed}`, "--regexp-ignore-case");
  }
  try {
    const raw = await runGit(root, args);
    const commits: CommitSummary[] = [];
    for (const record of raw.split("\0")) {
      const cleaned = record.trim();
      if (!cleaned) {
        continue;
      }
      const fields = cleaned.split("\x1f");
      const sha = fields[0]?.trim() ?? "";
      if (!sha) {
        continue;
      }
      const refsRaw = fields[5]?.trim() ?? "";
      const refs = refsRaw
        ? refsRaw
            .split(",")
            .map((r) => r.trim())
            .filter(Boolean)
        : [];
      commits.push({
        sha,
        shortSha: fields[1]?.trim() ?? sha.slice(0, 7),
        subject: fields[2]?.trim() ?? "(no subject)",
        author: fields[3]?.trim() ?? "",
        relativeDate: fields[4]?.trim() ?? "",
        refs,
      });
    }
    return commits;
  } catch {
    return [];
  }
}

export async function getCommitDiff(
  repoPath: string,
  sha: string,
  maxLinesPerFile: number,
): Promise<ReadonlyArray<FileDiff>> {
  const root = await resolveRepoRoot(repoPath);
  const raw = await runGit(root, [
    "show",
    "--format=",
    "--no-color",
    "--unified=3",
    "--no-ext-diff",
    sha,
  ]);
  return parseUnifiedDiff(raw, {
    section: "branch",
    maxLinesPerFile,
  });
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
  direction: "stage" | "unstage",
): Promise<void> {
  const root = await resolveRepoRoot(repoPath);
  const dir = await mkdtemp(join(tmpdir(), "git-diff-tree-patch-"));
  const patchFile = join(dir, "hunk.patch");
  try {
    await writeFile(patchFile, patch, "utf8");
    const args =
      direction === "unstage"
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
  const status = await getRepoStatus(repoPath, "uncommitted");
  const root = status.repoPath;
  const targetSet = paths.length > 0 ? new Set(paths) : null;

  const trackedTargets: string[] = [];
  const untrackedTargets: string[] = [];

  for (const entry of status.entries) {
    if (targetSet && !targetSet.has(entry.path)) {
      continue;
    }
    if (entry.tracked) {
      trackedTargets.push(entry.path);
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
 * Computes a fast lightweight fingerprint of the repository's HEAD and working
 * tree status for visibility-gated live auto-refresh.
 */
export async function getRepoFingerprint(repoPath: string): Promise<string> {
  const root = await resolveRepoRoot(repoPath);
  const statusRaw = await runGit(root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    "--untracked-files=normal",
  ]);
  return createHash("sha1").update(statusRaw).digest("hex").slice(0, 16);
}

async function resolveScanDirs(extraScanDirs: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
  const dirs = new Set<string>();
  const home = homedir();

  for (const dir of extraScanDirs) {
    const expanded = dir.startsWith("~/") ? join(home, dir.slice(2)) : dir;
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

    const mainWorktreePath = worktrees[0]?.path ?? repoDir;
    const mainProjectName = basename(mainWorktreePath);

    const validWorktrees = worktrees.filter((wt) => !wt.prunable && !wt.bare);
    const descriptors = await mapWithConcurrency(
      validWorktrees,
      6,
      async (wt): Promise<RepoDescriptor | null> => {
        try {
          const [wtStat, wtGitStat] = await Promise.all([
            stat(wt.path),
            stat(join(wt.path, ".git")),
          ]);
          const isWorktree = wt.path !== mainWorktreePath || wtGitStat.isFile();
          const activity = await inspectWorktreeActivity(wt.path, wtGitStat.isFile());
          const isWorkspaceRoot = workspaceRootSet.has(wt.path);
          const recentMs = recentRepos[wt.path] ?? 0;
          const lastModifiedMs = Math.max(wtStat.mtimeMs, wtGitStat.mtimeMs);
          const lastActivityMs = Math.max(recentMs, activity.gitActivityMs, lastModifiedMs);
          const active = isWorkspaceRoot || activity.changedCount > 0;

          return {
            path: wt.path,
            name: basename(wt.path),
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
