import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseWorktreeListPorcelain } from "../src/domain/parse-worktree.ts";
import { computeInlineWordDiff, pairChangedLines } from "../src/domain/word-diff.ts";
import { enrichHunkLines } from "../src/ui/diff-renderer.ts";

describe("computeInlineWordDiff and pairChangedLines", () => {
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

  it("pairs modified lines by similarity instead of index when unrelated lines are inserted above", () => {
    const dels = ["export const prices: AdminCustomerPrice[] = ["];
    const adds = [
      "const destinationPrefix = (value: string) => DestinationPrefixSchema.parse(value);",
      "",
      "export const prices: AdminDestinationPrefixPrice[] = [",
    ];
    const matches = pairChangedLines(dels, adds);
    assert.deepEqual(matches, [{ delIndex: 0, addIndex: 2 }]);
  });

  it("does not let \\ No newline meta lines break del/add pairing in enrichHunkLines", () => {
    const enriched = enrichHunkLines([
      { kind: "del", oldLine: 1, newLine: null, text: "const value = oldName;" },
      { kind: "meta", oldLine: null, newLine: null, text: "\\ No newline at end of file" },
      { kind: "add", oldLine: null, newLine: 1, text: "const value = newName;" },
    ]);
    const delEntry = enriched.unified.find((e) => e.line.kind === "del");
    const addEntry = enriched.unified.find((e) => e.line.kind === "add");
    assert.ok(delEntry?.segments?.some((s) => s.changed && s.text === "oldName"));
    assert.ok(addEntry?.segments?.some((s) => s.changed && s.text === "newName"));
  });

  it("classifies gutter bars as modified, deleted, added, or null like Zed", () => {
    const enriched = enrichHunkLines([
      { kind: "context", oldLine: 1, newLine: 1, text: "const a = 1;" },
      { kind: "del", oldLine: 2, newLine: null, text: "const b = 2;" },
      { kind: "add", oldLine: null, newLine: 2, text: "const b = 20;" },
      { kind: "context", oldLine: 3, newLine: 3, text: "const c = 3;" },
      { kind: "del", oldLine: 4, newLine: null, text: "const dead = true;" },
      { kind: "context", oldLine: 5, newLine: 4, text: "const d = 4;" },
      { kind: "add", oldLine: null, newLine: 5, text: "const added = 5;" },
    ]);

    assert.deepEqual(
      enriched.unified.map((e) => [e.line.kind, e.gutterBar]),
      [
        ["context", null],
        ["del", "modified"],
        ["add", "modified"],
        ["context", null],
        ["del", "deleted"],
        ["context", null],
        ["add", "added"],
      ],
    );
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
