import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import {
  applyHunkPatch,
  commitChanges,
  getProjectDiffs,
  getRepoFingerprint,
  getRepoStatus,
  restorePaths,
  stagePaths,
  unstagePaths,
} from "../src/infrastructure/git-cli.ts";
import { createPrefsStore } from "../src/infrastructure/prefs-store.ts";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: ReadonlyArray<string>): Promise<void> {
  await execFileAsync("git", [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

describe("git-cli integration (real temporary repos)", () => {
  it("handles unborn repos, staging, unstaging, hunk staging, untracked diffs, and restore", async () => {
    const dir = await mkdtemp(join(tmpdir(), "git-diff-tree-int-"));
    try {
      await git(dir, ["init", "-b", "main"]);
      await git(dir, ["config", "user.name", "Test User"]);
      await git(dir, ["config", "user.email", "test@example.com"]);

      // 1. Unborn repo: create file, stage, then unstage without HEAD.
      await mkdir(join(dir, "apps/web/src/pricing"), { recursive: true });
      const pricingFile = "apps/web/src/pricing/calc.ts";
      await writeFile(
        join(dir, pricingFile),
        "export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\nexport const f = 6;\nexport const g = 7;\nexport const h = 8;\nexport const i = 9;\nexport const j = 10;\nexport const k = 11;\n",
        "utf8",
      );

      let status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.branch.unborn, true);
      assert.equal(status.totalFiles, 1);
      assert.equal(status.entries[0]?.tracked, false);
      assert.equal(status.entries[0]?.unstagedStat.added, 11);

      await stagePaths(dir, [pricingFile]);
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.hasStaged, true);
      assert.equal(status.hasUnstaged, false);

      await unstagePaths(dir, [pricingFile]);
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.hasStaged, false);
      assert.equal(status.hasUnstaged, true);

      // 2. Make initial commit, then create two separate hunks + an untracked file.
      await stagePaths(dir, [pricingFile]);
      await git(dir, ["commit", "-m", "init"]);

      await writeFile(
        join(dir, pricingFile),
        "export const a = 100;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\nexport const f = 6;\nexport const g = 7;\nexport const h = 8;\nexport const i = 9;\nexport const j = 10;\nexport const k = 1100;\n",
        "utf8",
      );
      await writeFile(join(dir, "apps/web/src/pricing/new-file.ts"), "export const x = true;\n", "utf8");

      const diffsRes = await getProjectDiffs(dir, {
        scope: "uncommitted",
        baseBranch: null,
        maxLinesPerFile: 400,
      });
      const calcDiff = diffsRes.diffs.find((d) => d.path === pricingFile);
      const untrackedDiff = diffsRes.diffs.find((d) => d.path === "apps/web/src/pricing/new-file.ts");
      assert.ok(calcDiff);
      assert.ok(untrackedDiff);
      assert.equal(calcDiff.hunks.length, 2);
      assert.equal(untrackedDiff.kind, "untracked");
      assert.equal(untrackedDiff.added, 1);

      // 3. Stage ONLY the first hunk -> file becomes partially staged!
      const firstHunk = calcDiff.hunks[0];
      assert.ok(firstHunk);
      await applyHunkPatch(dir, firstHunk.patch, "stage");

      status = await getRepoStatus(dir, "uncommitted");
      const calcEntry = status.entries.find((e) => e.path === pricingFile);
      assert.ok(calcEntry);
      assert.equal(calcEntry.stagedKind, "modified");
      assert.equal(calcEntry.unstagedKind, "modified");
      assert.equal(calcEntry.stagedStat.added, 1);
      assert.equal(calcEntry.unstagedStat.added, 1);

      // 4. Unstage that hunk back.
      const stagedDiffs = await getProjectDiffs(dir, {
        scope: "uncommitted",
        baseBranch: null,
        section: "staged",
        maxLinesPerFile: 400,
      });
      const stagedHunk = stagedDiffs.diffs[0]?.hunks[0];
      assert.ok(stagedHunk);
      await applyHunkPatch(dir, stagedHunk.patch, "unstage");

      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.hasStaged, false);

      // 5. Restore tracked file only; untracked stays unless includeUntracked is true.
      await restorePaths(dir, [pricingFile], { includeUntracked: false });
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.totalFiles, 1);
      assert.equal(status.entries[0]?.path, "apps/web/src/pricing/new-file.ts");

      // 6. Staged rename unstaging restores BOTH old and new paths in the index.
      const renamedFile = "apps/web/src/pricing/calc-renamed.ts";
      await git(dir, ["mv", pricingFile, renamedFile]);
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.hasStaged, true);
      await unstagePaths(dir, [renamedFile]);
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.hasStaged, false);

      // 7. Commit and amend work cleanly.
      await stagePaths(dir, ["apps/web/src/pricing/new-file.ts"]);
      await commitChanges(dir, "feat: add new file", { amend: false });
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.lastCommitSubject, "feat: add new file");
      await commitChanges(dir, "feat: add new file (amended)", { amend: true });
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(status.lastCommitSubject, "feat: add new file (amended)");

      // 8. Fingerprint detects subsequent edits to an already-dirty file,
      //    diff.noprefix/mnemonicPrefix configs do not break diffs,
      //    discard hunk reverses only the chosen hunk, and restorePaths tolerates staged deletions.
      await git(dir, ["config", "diff.noprefix", "true"]);
      await git(dir, ["config", "diff.mnemonicPrefix", "true"]);

      await writeFile(
        join(dir, pricingFile),
        "export const a = 200;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\nexport const f = 6;\nexport const g = 7;\nexport const h = 8;\nexport const i = 9;\nexport const j = 10;\nexport const k = 2200;\n",
        "utf8",
      );
      const fp1 = await getRepoFingerprint(dir);

      await writeFile(
        join(dir, pricingFile),
        "export const a = 201;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\nexport const f = 6;\nexport const g = 7;\nexport const h = 8;\nexport const i = 9;\nexport const j = 10;\nexport const k = 2200;\n// extra line\n",
        "utf8",
      );
      const fp2 = await getRepoFingerprint(dir);
      assert.notEqual(fp1, fp2, "fingerprint must change when an already-dirty file is edited");

      const noprefixDiffs = await getProjectDiffs(dir, {
        scope: "uncommitted",
        baseBranch: null,
        maxLinesPerFile: 400,
      });
      const calcAfter = noprefixDiffs.diffs.find((d) => d.path === pricingFile);
      assert.ok(calcAfter);
      assert.equal(calcAfter.hunks.length, 2);

      // Discard only the first hunk; second hunk must remain.
      const discardTarget = calcAfter.hunks[0];
      assert.ok(discardTarget);
      await applyHunkPatch(dir, discardTarget.patch, "discard");
      const afterDiscard = await getProjectDiffs(dir, {
        scope: "uncommitted",
        baseBranch: null,
        maxLinesPerFile: 400,
      });
      const calcRemaining = afterDiscard.diffs.find((d) => d.path === pricingFile);
      assert.ok(calcRemaining);
      assert.equal(calcRemaining.hunks.length, 1);

      // Staged deletion + restore all tracked edits must not throw.
      await git(dir, ["rm", "apps/web/src/pricing/new-file.ts"]);
      await restorePaths(dir, [], { includeUntracked: false });
      status = await getRepoStatus(dir, "uncommitted");
      assert.equal(
        status.entries.some((e) => e.tracked && e.unstagedKind !== null),
        false,
      );
      assert.equal(status.hasStaged, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("persists and reloads UI preferences atomically under concurrent saves", async () => {
    const dir = await mkdtemp(join(tmpdir(), "git-diff-tree-prefs-"));
    try {
      const store = createPrefsStore(dir);
      const initial = await store.load();
      assert.equal(initial.view, "tree");
      assert.equal(initial.groupBy, "staged-unstaged");

      await Promise.all([
        store.save({ view: "list" }),
        store.save({ diffStyle: "split" }),
        store.save({ collapsedSections: ["staged"], commitDrafts: { "/repo/a": "wip: fix" } }),
      ]);

      const reloaded = await store.load();
      assert.equal(reloaded.view, "list");
      assert.equal(reloaded.diffStyle, "split");
      assert.deepEqual(reloaded.collapsedSections, ["staged"]);
      assert.deepEqual(reloaded.commitDrafts, { "/repo/a": "wip: fix" });
      assert.equal(reloaded.groupBy, "staged-unstaged");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gives staged and unstaged independent maxFiles budgets and pins includePaths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "git-diff-tree-budget-"));
    try {
      await git(dir, ["init", "-b", "main"]);
      await git(dir, ["config", "user.name", "Test User"]);
      await git(dir, ["config", "user.email", "test@example.com"]);

      const trackedNames = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"];
      for (const name of trackedNames) {
        await writeFile(join(dir, name), `export const v = "${name}-v1";\n`, "utf8");
      }
      await stagePaths(dir, trackedNames);
      await git(dir, ["commit", "-m", "init"]);

      // Stage 3 modified files so staged exceeds maxFiles=2.
      for (const name of ["a.ts", "b.ts", "c.ts"]) {
        await writeFile(join(dir, name), `export const v = "${name}-staged";\n`, "utf8");
      }
      await stagePaths(dir, ["a.ts", "b.ts", "c.ts"]);

      // Leave 3 tracked files + 1 untracked file unstaged so unstaged also exceeds maxFiles=2.
      for (const name of ["d.ts", "e.ts", "f.ts"]) {
        await writeFile(join(dir, name), `export const v = "${name}-unstaged";\n`, "utf8");
      }
      await writeFile(join(dir, "z-untracked.ts"), "export const z = 1;\n", "utf8");

      const res = await getProjectDiffs(dir, {
        scope: "uncommitted",
        baseBranch: null,
        maxLinesPerFile: 200,
        maxFiles: 2,
        includePaths: ["c.ts", "f.ts", "z-untracked.ts"],
      });

      const stagedPaths = res.diffs.filter((d) => d.section === "staged").map((d) => d.path);
      const unstagedPaths = res.diffs.filter((d) => d.section === "unstaged").map((d) => d.path);

      assert.equal(stagedPaths.length, 2, "staged receives its own maxFiles budget");
      assert.ok(stagedPaths.includes("c.ts"), "pinned staged file stays included");
      assert.equal(unstagedPaths.length, 2, "unstaged receives its own maxFiles budget");
      assert.ok(unstagedPaths.includes("f.ts"), "pinned tracked unstaged file stays included");
      assert.ok(unstagedPaths.includes("z-untracked.ts"), "pinned untracked file stays included");
      assert.equal(res.totalDiffFiles, 7);
      assert.equal(res.omittedFiles, 3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
