import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RepoDescriptor } from "../src/domain/git-types.ts";
import { formatRelativeRecency, groupAndSortRepos } from "../src/domain/repo-sort.ts";

function makeRepo(overrides: Partial<RepoDescriptor> & { readonly name: string }): RepoDescriptor {
  return {
    path: overrides.path ?? `/projects/${overrides.name}`,
    name: overrides.name,
    projectName: overrides.projectName ?? overrides.name,
    branch: overrides.branch ?? "main",
    isWorktree: overrides.isWorktree ?? false,
    isWorkspaceRoot: overrides.isWorkspaceRoot ?? false,
    active: overrides.active ?? false,
    changedCount: overrides.changedCount ?? 0,
    stagedCount: overrides.stagedCount ?? 0,
    lastModifiedMs: overrides.lastModifiedMs ?? 1000,
    lastActivityMs: overrides.lastActivityMs ?? 1000,
  };
}

describe("groupAndSortRepos", () => {
  it("groups Active before Inactive and sorts each group by recency descending", () => {
    const repos: ReadonlyArray<RepoDescriptor> = [
      makeRepo({ name: "old-clean", active: false, lastActivityMs: 100 }),
      makeRepo({ name: "recent-clean", active: false, lastActivityMs: 900 }),
      makeRepo({ name: "older-dirty", active: true, changedCount: 3, lastActivityMs: 500 }),
      makeRepo({ name: "feature-auth", active: true, changedCount: 48, lastActivityMs: 1000, isWorktree: true }),
      makeRepo({ name: "ws-root", active: true, isWorkspaceRoot: true, lastActivityMs: 200 }),
    ];

    const grouped = groupAndSortRepos(repos);
    assert.deepEqual(
      grouped.active.map((r) => r.name),
      ["ws-root", "feature-auth", "older-dirty"],
    );
    assert.deepEqual(
      grouped.inactive.map((r) => r.name),
      ["recent-clean", "old-clean"],
    );
    assert.deepEqual(
      grouped.ordered.map((r) => r.name),
      ["ws-root", "feature-auth", "older-dirty", "recent-clean", "old-clean"],
    );
  });

  it("filters across project, worktree, branch, and path while preserving Active/Inactive grouping", () => {
    const repos: ReadonlyArray<RepoDescriptor> = [
      makeRepo({ name: "feature-auth", projectName: "acme-app", branch: "feature-auth", active: true, lastActivityMs: 900 }),
      makeRepo({ name: "acme-ai", projectName: "acme-ai", branch: "main", active: false, lastActivityMs: 400 }),
      makeRepo({ name: "docs-site", projectName: "docs-site", branch: "main", active: false, lastActivityMs: 800 }),
    ];

    const grouped = groupAndSortRepos(repos, "acme");
    assert.deepEqual(grouped.active.map((r) => r.name), ["feature-auth"]);
    assert.deepEqual(grouped.inactive.map((r) => r.name), ["acme-ai"]);
  });

  it("formats compact relative recency labels", () => {
    const now = 1_700_000_000_000;
    assert.equal(formatRelativeRecency(now - 20_000, now), "now");
    assert.equal(formatRelativeRecency(now - 15 * 60_000, now), "15m");
    assert.equal(formatRelativeRecency(now - 3 * 3_600_000, now), "3h");
    assert.equal(formatRelativeRecency(now - 5 * 86_400_000, now), "5d");
  });
});
