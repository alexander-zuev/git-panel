import type { RepoDescriptor } from "./git-types.ts";

export type GroupedRepos = {
  readonly active: ReadonlyArray<RepoDescriptor>;
  readonly inactive: ReadonlyArray<RepoDescriptor>;
  readonly ordered: ReadonlyArray<RepoDescriptor>;
};

function compareByRecency(a: RepoDescriptor, b: RepoDescriptor): number {
  if (a.isWorkspaceRoot !== b.isWorkspaceRoot) {
    return a.isWorkspaceRoot ? -1 : 1;
  }
  if (b.lastActivityMs !== a.lastActivityMs) {
    return b.lastActivityMs - a.lastActivityMs;
  }
  if (b.changedCount !== a.changedCount) {
    return b.changedCount - a.changedCount;
  }
  return a.name.localeCompare(b.name);
}

/**
 * Splits discovered repositories and worktrees into Active (workspace roots or
 * repos with uncommitted changes) and Inactive (clean), sorted by recency.
 */
export function groupAndSortRepos(
  repos: ReadonlyArray<RepoDescriptor>,
  query = "",
): GroupedRepos {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? repos.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.projectName.toLowerCase().includes(q) ||
          r.branch.toLowerCase().includes(q) ||
          r.path.toLowerCase().includes(q),
      )
    : repos;

  const active: RepoDescriptor[] = [];
  const inactive: RepoDescriptor[] = [];

  for (const repo of filtered) {
    if (repo.active) {
      active.push(repo);
    } else {
      inactive.push(repo);
    }
  }

  active.sort(compareByRecency);
  inactive.sort(compareByRecency);

  return {
    active,
    inactive,
    ordered: [...active, ...inactive],
  };
}

/**
 * Formats an epoch millisecond timestamp as a compact relative recency label.
 */
export function formatRelativeRecency(timestampMs: number, nowMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return "";
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) {
    return "now";
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return `${diffHour}h`;
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) {
    return `${diffDay}d`;
  }
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) {
    return `${diffMonth}mo`;
  }
  return `${Math.floor(diffMonth / 12)}y`;
}
