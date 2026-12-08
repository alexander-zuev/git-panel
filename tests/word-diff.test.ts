import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseWorktreeListPorcelain } from "../src/domain/parse-worktree.ts";
import { computeInlineWordDiff } from "../src/domain/word-diff.ts";

describe("computeInlineWordDiff", () => {
  it("highlights only changed identifiers inside modified lines like Zed", () => {
    const pair = computeInlineWordDiff(
      "  AdminCustomerPrice,",
      "  AdminDestinationPrefixPrice,",
    );
    assert.deepEqual(pair.delSegments, [
      { text: "  ", changed: false },
      { text: "AdminCustomerPrice", changed: true },
      { text: ",", changed: false },
    ]);
    assert.deepEqual(pair.addSegments, [
      { text: "  ", changed: false },
      { text: "AdminDestinationPrefixPrice", changed: true },
      { text: ",", changed: false },
    ]);
  });
});

describe("parseWorktreeListPorcelain", () => {
  it("parses linked worktrees, nested .claude worktrees, detached HEAD, and prunable entries", () => {
    const raw = [
      "worktree /Users/demo/projects/acme-app",
      "HEAD 2f18f4967a268f1438dd2af7c31e6befe95629eb",
      "branch refs/heads/main",
      "",
      "worktree /tmp/dead-wt",
      "HEAD 98b36d79a1271df70adfd539dcd82a998f62650a",
      "detached",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /Users/demo/projects/acme-app/.worktrees/feature-auth",
      "HEAD 7800cbf10d6d856c10de22f716567a724ff3b2e0",
      "branch refs/heads/feature-auth",
      "",
    ].join("\n");

    const parsed = parseWorktreeListPorcelain(raw);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0]?.branch, "main");
    assert.equal(parsed[0]?.prunable, false);
    assert.equal(parsed[1]?.detached, true);
    assert.equal(parsed[1]?.prunable, true);
    assert.equal(parsed[1]?.branch, "HEAD @ 98b36d7");
    assert.equal(parsed[2]?.branch, "feature-auth");
    assert.equal(parsed[2]?.prunable, false);
  });
});
