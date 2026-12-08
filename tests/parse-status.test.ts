import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mergeStatusWithStats,
  parseBranchNameStatusZ,
  parseNumstatZ,
  parsePorcelainV2,
} from "../src/domain/parse-status.ts";

describe("parsePorcelainV2", () => {
  it("parses branch metadata, partial staging, renames, conflicts, spaces, and untracked files", () => {
    const raw = [
      "# branch.oid 0123456789abcdef0123456789abcdef01234567",
      "# branch.head feature-auth",
      "# branch.upstream origin/feature-auth",
      "# branch.ab +2 -1",
      "1 MM N... 100644 100644 100644 aaaa bbbb apps/web/src/price handler.ts",
      "2 R. N... 100644 100644 100644 aaaa bbbb R100 apps/web/new-name.ts",
      "apps/web/old-name.ts",
      "u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict.ts",
      "? docs/notes with spaces.md",
      "",
    ].join("\0");

    const parsed = parsePorcelainV2(raw);

    assert.equal(parsed.branch.head, "feature-auth");
    assert.equal(parsed.branch.upstream, "origin/feature-auth");
    assert.equal(parsed.branch.ahead, 2);
    assert.equal(parsed.branch.behind, 1);
    assert.equal(parsed.branch.detached, false);
    assert.equal(parsed.branch.unborn, false);

    assert.equal(parsed.entries.length, 4);

    assert.deepEqual(parsed.entries[0], {
      path: "apps/web/src/price handler.ts",
      origPath: null,
      stagedKind: "modified",
      unstagedKind: "modified",
      tracked: true,
      conflicted: false,
      submodule: false,
    });

    assert.deepEqual(parsed.entries[1], {
      path: "apps/web/new-name.ts",
      origPath: "apps/web/old-name.ts",
      stagedKind: "renamed",
      unstagedKind: null,
      tracked: true,
      conflicted: false,
      submodule: false,
    });

    assert.equal(parsed.entries[2]?.conflicted, true);
    assert.equal(parsed.entries[2]?.unstagedKind, "conflicted");

    assert.equal(parsed.entries[3]?.path, "docs/notes with spaces.md");
    assert.equal(parsed.entries[3]?.tracked, false);
    assert.equal(parsed.entries[3]?.unstagedKind, "untracked");
  });

  it("handles unborn repos and detached HEAD cleanly", () => {
    const unbornRaw = ["# branch.oid (initial)", "# branch.head main", ""].join("\0");
    const unborn = parsePorcelainV2(unbornRaw);
    assert.equal(unborn.branch.unborn, true);
    assert.equal(unborn.branch.head, "main");
    assert.equal(unborn.branch.oid, null);

    const detachedRaw = [
      "# branch.oid deadbeef1234567890",
      "# branch.head (detached)",
      "",
    ].join("\0");
    const detached = parsePorcelainV2(detachedRaw);
    assert.equal(detached.branch.detached, true);
    assert.equal(detached.branch.head, "HEAD @ deadbee");
  });
});

describe("parseNumstatZ and mergeStatusWithStats", () => {
  it("parses standard, binary, and NUL-separated rename numstat entries", () => {
    const raw = [
      "112\t82\tapps/web/src/a.ts",
      "-\t-\tassets/logo.png",
      "15\t3\t",
      "old/dir/file.ts",
      "new/dir/file.ts",
      "",
    ].join("\0");

    const stats = parseNumstatZ(raw);
    assert.deepEqual(stats.get("apps/web/src/a.ts"), { added: 112, removed: 82, binary: false });
    assert.deepEqual(stats.get("assets/logo.png"), { added: 0, removed: 0, binary: true });
    assert.deepEqual(stats.get("new/dir/file.ts"), { added: 15, removed: 3, binary: false });
  });

  it("merges staged, unstaged, and untracked stats onto status entries", () => {
    const parsed = parsePorcelainV2(
      [
        "1 MM N... 100644 100644 100644 a b partial.ts",
        "? brand-new.ts",
        "",
      ].join("\0"),
    );

    const merged = mergeStatusWithStats(
      parsed.entries,
      new Map([["partial.ts", { added: 10, removed: 2, binary: false }]]),
      new Map([["partial.ts", { added: 5, removed: 1, binary: false }]]),
      new Map([["brand-new.ts", { added: 42, removed: 0, binary: false }]]),
    );

    assert.deepEqual(merged[0]?.stagedStat, { added: 10, removed: 2, binary: false });
    assert.deepEqual(merged[0]?.unstagedStat, { added: 5, removed: 1, binary: false });
    assert.deepEqual(merged[1]?.unstagedStat, { added: 42, removed: 0, binary: false });
  });

  it("parses branch diff name-status with renames", () => {
    const raw = ["R100", "old.ts", "new.ts", "M", "edited.ts", ""].join("\0");
    const stats = new Map([
      ["new.ts", { added: 2, removed: 2, binary: false }],
      ["edited.ts", { added: 8, removed: 1, binary: false }],
    ]);
    const entries = parseBranchNameStatusZ(raw, stats);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]?.origPath, "old.ts");
    assert.equal(entries[0]?.unstagedKind, "renamed");
    assert.equal(entries[1]?.unstagedStat.added, 8);
  });
});
