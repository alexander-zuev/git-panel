import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  closeDiffTab,
  createInitialDiffTabs,
  isDiffTabClosable,
  openDiffTab,
  openFileDiffTab,
  resolveFileClickTab,
  type DiffTab,
} from "../src/domain/diff-tabs.ts";
import { ZERO_STAT, type SectionFileItem, type SectionId } from "../src/domain/git-types.ts";

function makeFileItem(section: SectionId, path = "src/app.ts"): SectionFileItem {
  const idx = path.lastIndexOf("/");
  return {
    key: `${section}:${path}`,
    section,
    path,
    origPath: null,
    fileName: idx === -1 ? path : path.slice(idx + 1),
    dirPath: idx === -1 ? "" : path.slice(0, idx),
    kind: "modified",
    stat: ZERO_STAT,
    checkState: section === "staged" ? "checked" : "unchecked",
    partiallyStaged: false,
    conflicted: false,
    tracked: section !== "untracked",
  };
}

describe("diff-tabs", () => {
  it("starts with only Uncommitted Changes in uncommitted scope and Branch vs base in branch scope", () => {
    const uncommitted = createInitialDiffTabs("uncommitted", null);
    assert.deepEqual(
      uncommitted.tabs.map((t) => t.id),
      ["uncommitted"],
    );
    assert.equal(uncommitted.activeTabId, "uncommitted");
    assert.equal(isDiffTabClosable(uncommitted, "uncommitted"), false);

    const branch = createInitialDiffTabs("branch", "main");
    assert.deepEqual(branch.tabs, [{ kind: "branch", id: "branch", label: "Branch vs main" }]);
    assert.equal(branch.activeTabId, "branch");
    assert.equal(isDiffTabClosable(branch, "branch"), false);
  });

  it("routes file clicks to Staged Changes, Unstaged Changes, Uncommitted Changes, or Branch", () => {
    assert.equal(
      resolveFileClickTab("uncommitted", makeFileItem("staged"), null).id,
      "staged",
    );
    assert.equal(
      resolveFileClickTab("uncommitted", makeFileItem("unstaged"), null).id,
      "unstaged",
    );
    assert.equal(
      resolveFileClickTab("uncommitted", makeFileItem("tracked"), null).id,
      "uncommitted",
    );
    assert.equal(
      resolveFileClickTab("uncommitted", makeFileItem("untracked"), null).id,
      "uncommitted",
    );
    assert.equal(
      resolveFileClickTab("uncommitted", makeFileItem("all"), null).id,
      "uncommitted",
    );
    assert.deepEqual(resolveFileClickTab("branch", makeFileItem("all"), "main"), {
      kind: "branch",
      id: "branch",
      label: "Branch vs main",
    });
  });

  it("opens Staged and Unstaged tabs on demand without duplicating existing tabs", () => {
    let state = createInitialDiffTabs("uncommitted", null);

    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("unstaged"), null));
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "unstaged"],
    );
    assert.equal(state.activeTabId, "unstaged");
    assert.equal(isDiffTabClosable(state, "uncommitted"), true);
    assert.equal(isDiffTabClosable(state, "unstaged"), true);

    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("staged"), null));
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "unstaged", "staged"],
    );
    assert.equal(state.activeTabId, "staged");

    // Re-opening an already open tab focuses it without duplicating.
    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("unstaged"), null));
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "unstaged", "staged"],
    );
    assert.equal(state.activeTabId, "unstaged");
  });

  it("allows closing Uncommitted Changes when other tabs exist and falls back when closing the last tab", () => {
    let state = createInitialDiffTabs("uncommitted", null);
    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("staged"), null));
    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("unstaged"), null));

    // Close Uncommitted Changes so only Staged + Unstaged remain (matching Zed).
    state = closeDiffTab(state, "uncommitted", "uncommitted", null);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["staged", "unstaged"],
    );
    assert.equal(state.activeTabId, "unstaged");

    // Close active Unstaged tab -> activates neighbor (Staged).
    state = closeDiffTab(state, "unstaged", "uncommitted", null);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["staged"],
    );
    assert.equal(state.activeTabId, "staged");
    assert.equal(isDiffTabClosable(state, "staged"), true);

    // Closing the final Staged tab falls back to Uncommitted Changes.
    state = closeDiffTab(state, "staged", "uncommitted", null);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted"],
    );
    assert.equal(state.activeTabId, "uncommitted");
    assert.equal(isDiffTabClosable(state, "uncommitted"), false);

    // Closing the sole Uncommitted Changes tab is a no-op.
    const afterNoOp = closeDiffTab(state, "uncommitted", "uncommitted", null);
    assert.deepEqual(afterNoOp, state);
  });

  it("activates the tab at the same index when closing a middle active tab", () => {
    let state = createInitialDiffTabs("uncommitted", null);
    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("staged"), null));
    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("unstaged"), null));
    state = openDiffTab(state, resolveFileClickTab("uncommitted", makeFileItem("staged"), null));
    assert.equal(state.activeTabId, "staged");

    state = closeDiffTab(state, "staged", "uncommitted", null);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "unstaged"],
    );
    assert.equal(state.activeTabId, "unstaged");
  });

  it("reuses preview slot for unpinned file tabs and appends or upgrades pinned file tabs", () => {
    let state = createInitialDiffTabs("uncommitted", null);

    const previewA: Extract<DiffTab, { readonly kind: "file" }> = {
      kind: "file",
      id: "file:unstaged:a.ts",
      label: "a.ts",
      path: "a.ts",
      section: "unstaged",
      pinned: false,
    };
    const previewB: Extract<DiffTab, { readonly kind: "file" }> = {
      kind: "file",
      id: "file:unstaged:b.ts",
      label: "b.ts",
      path: "b.ts",
      section: "unstaged",
      pinned: false,
    };
    const pinnedB: Extract<DiffTab, { readonly kind: "file" }> = {
      ...previewB,
      pinned: true,
    };
    const pinnedC: Extract<DiffTab, { readonly kind: "file" }> = {
      kind: "file",
      id: "file:staged:c.ts",
      label: "c.ts",
      path: "c.ts",
      section: "staged",
      pinned: true,
    };

    state = openFileDiffTab(state, previewA);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "file:unstaged:a.ts"],
    );

    state = openFileDiffTab(state, previewB);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "file:unstaged:b.ts"],
    );

    // Pinning the existing preview tab upgrades it in place.
    state = openFileDiffTab(state, pinnedB);
    const bTab = state.tabs.find((t) => t.id === "file:unstaged:b.ts");
    assert.equal(bTab?.kind === "file" ? bTab.pinned : false, true);

    // Adding another pinned tab appends alongside b.ts.
    state = openFileDiffTab(state, pinnedC);
    assert.deepEqual(
      state.tabs.map((t) => t.id),
      ["uncommitted", "file:unstaged:b.ts", "file:staged:c.ts"],
    );
  });
});
