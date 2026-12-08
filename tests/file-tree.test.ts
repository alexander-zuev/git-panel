import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSections, flattenVisibleNodes } from "../src/domain/file-tree.ts";
import { ZERO_STAT, type StatusEntry } from "../src/domain/git-types.ts";

function makeEntry(overrides: Partial<StatusEntry> & { readonly path: string }): StatusEntry {
  return {
    path: overrides.path,
    origPath: overrides.origPath ?? null,
    stagedKind: overrides.stagedKind ?? null,
    unstagedKind: overrides.unstagedKind ?? null,
    stagedStat: overrides.stagedStat ?? ZERO_STAT,
    unstagedStat: overrides.unstagedStat ?? ZERO_STAT,
    tracked: overrides.tracked ?? true,
    conflicted: overrides.conflicted ?? false,
    submodule: overrides.submodule ?? false,
  };
}

describe("buildSections", () => {
  it("collapses single-child folder chains like Zed and keeps stats and counts accurate", () => {
    const entries: ReadonlyArray<StatusEntry> = [
      makeEntry({
        path: "apps/web/src/server/application/pricing/get-prefix.handler.ts",
        unstagedKind: "modified",
        unstagedStat: { added: 112, removed: 82, binary: false },
      }),
      makeEntry({
        path: "apps/web/src/server/application/pricing/list-caller-ids.handler.ts",
        unstagedKind: "modified",
        unstagedStat: { added: 16, removed: 10, binary: false },
      }),
    ];

    const sections = buildSections(entries, { groupBy: "staged-unstaged", view: "tree" });
    assert.equal(sections.length, 2);
    assert.equal(sections[0]?.id, "staged");
    assert.equal(sections[0]?.fileCount, 0);
    assert.equal(sections[0]?.emptyLabel, "No staged changes yet");

    const unstaged = sections[1];
    assert.ok(unstaged);
    assert.equal(unstaged.fileCount, 2);
    assert.equal(unstaged.added, 128);
    assert.equal(unstaged.removed, 92);
    assert.equal(unstaged.nodes.length, 1);

    const folder = unstaged.nodes[0];
    assert.equal(folder?._tag, "Folder");
    if (folder?._tag === "Folder") {
      assert.equal(folder.name, "apps/web/src/server/application/pricing");
      assert.equal(folder.fullPath, "apps/web/src/server/application/pricing");
      assert.equal(folder.fileCount, 2);
      assert.equal(folder.checkState, "unchecked");
      assert.equal(folder.children.length, 2);
    }
  });

  it("stops compacting folders when a directory has direct files or multiple child folders", () => {
    const entries: ReadonlyArray<StatusEntry> = [
      makeEntry({ path: "src/index.ts", unstagedKind: "modified" }),
      makeEntry({ path: "src/a/b/one.ts", unstagedKind: "modified" }),
      makeEntry({ path: "src/a/c/two.ts", unstagedKind: "modified" }),
    ];

    const sections = buildSections(entries, { groupBy: "none", view: "tree" });
    const rootFolder = sections[0]?.nodes[0];
    assert.equal(rootFolder?._tag, "Folder");
    if (rootFolder?._tag === "Folder") {
      // `src` cannot merge with `a` because `src` contains `index.ts`.
      assert.equal(rootFolder.name, "src");
      assert.equal(rootFolder.children[0]?._tag, "Folder");
      assert.equal(rootFolder.children[1]?._tag, "File");
      const subA = rootFolder.children[0];
      if (subA?._tag === "Folder") {
        // `a` cannot merge because it has two child folders (`b` and `c`).
        assert.equal(subA.name, "a");
        assert.equal(subA.children.length, 2);
      }
    }
  });

  it("duplicates partially staged files across Staged and Unstaged with distinct stats", () => {
    const entries: ReadonlyArray<StatusEntry> = [
      makeEntry({
        path: "src/pricing.ts",
        stagedKind: "modified",
        unstagedKind: "modified",
        stagedStat: { added: 20, removed: 5, binary: false },
        unstagedStat: { added: 7, removed: 2, binary: false },
      }),
    ];

    const sections = buildSections(entries, { groupBy: "staged-unstaged", view: "list" });
    assert.equal(sections[0]?.fileCount, 1);
    assert.equal(sections[0]?.added, 20);
    assert.equal(sections[0]?.checkState, "checked");

    assert.equal(sections[1]?.fileCount, 1);
    assert.equal(sections[1]?.added, 7);
    assert.equal(sections[1]?.checkState, "unchecked");

    const trackedSections = buildSections(entries, { groupBy: "tracked-untracked", view: "list" });
    const trackedNode = trackedSections[0]?.nodes[0];
    assert.equal(trackedNode?._tag, "File");
    if (trackedNode?._tag === "File") {
      assert.equal(trackedNode.item.checkState, "indeterminate");
      assert.equal(trackedNode.item.stat.added, 27);
    }
  });

  it("computes tri-state folder checkboxes and respects collapsed dirs when flattening", () => {
    const entries: ReadonlyArray<StatusEntry> = [
      makeEntry({ path: "pkg/a.ts", stagedKind: "modified" }),
      makeEntry({ path: "pkg/b.ts", unstagedKind: "modified" }),
    ];

    const sections = buildSections(entries, { groupBy: "none", view: "tree" });
    const folder = sections[0]?.nodes[0];
    assert.equal(folder?._tag, "Folder");
    if (folder?._tag === "Folder") {
      assert.equal(folder.checkState, "indeterminate");
      const expanded = flattenVisibleNodes(sections[0]?.nodes ?? [], new Set());
      assert.equal(expanded.length, 3);

      const collapsed = flattenVisibleNodes(sections[0]?.nodes ?? [], new Set([folder.id]));
      assert.equal(collapsed.length, 1);
    }
  });

  it("matches Zed nested folder collapsing across monorepo apps, docs, and packages", () => {
    const entries: ReadonlyArray<StatusEntry> = [
      makeEntry({ path: "apps/web/.storybook/features/admin-pricing-data.ts", unstagedKind: "modified" }),
      makeEntry({ path: "apps/web/.storybook/pages/changelog.stories.tsx", unstagedKind: "modified" }),
      makeEntry({ path: "apps/web/src/features/admin-pricing/queries/pricing-mutations.ts", unstagedKind: "modified" }),
      makeEntry({ path: "apps/web/src/pages/admin/admin-search.ts", unstagedKind: "modified" }),
      makeEntry({ path: "docs/decisions/adr-01.md", unstagedKind: "modified" }),
      makeEntry({ path: "packages/core/src/contracts/admin-pricing.ts", unstagedKind: "modified" }),
      makeEntry({ path: "packages/i18n/messages/en/admin.json", unstagedKind: "modified" }),
    ];

    const sections = buildSections(entries, { groupBy: "staged-unstaged", view: "tree" });
    const unstagedNodes = sections[1]?.nodes ?? [];
    assert.deepEqual(
      unstagedNodes.map((n) => (n._tag === "Folder" ? n.name : n.item.fileName)),
      ["apps/web", "docs/decisions", "packages"],
    );

    const appsWeb = unstagedNodes[0];
    assert.equal(appsWeb?._tag, "Folder");
    if (appsWeb?._tag === "Folder") {
      assert.deepEqual(
        appsWeb.children.map((n) => (n._tag === "Folder" ? n.name : n.item.fileName)),
        [".storybook", "src"],
      );
      const src = appsWeb.children[1];
      assert.equal(src?._tag, "Folder");
      if (src?._tag === "Folder") {
        assert.deepEqual(
          src.children.map((n) => (n._tag === "Folder" ? n.name : n.item.fileName)),
          ["features/admin-pricing/queries", "pages/admin"],
        );
      }
    }

    const packages = unstagedNodes[2];
    assert.equal(packages?._tag, "Folder");
    if (packages?._tag === "Folder") {
      assert.deepEqual(
        packages.children.map((n) => (n._tag === "Folder" ? n.name : n.item.fileName)),
        ["core/src/contracts", "i18n/messages/en"],
      );
    }
  });
});
