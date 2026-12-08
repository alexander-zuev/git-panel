import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildUntrackedFileDiff, parseUnifiedDiff } from "../src/domain/parse-diff.ts";

describe("parseUnifiedDiff", () => {
  it("parses hunks, line numbers, and apply-ready hunk patches", () => {
    const raw = [
      "diff --git a/src/math.ts b/src/math.ts",
      "index 1111111..2222222 100644",
      "--- a/src/math.ts",
      "+++ b/src/math.ts",
      "@@ -1,3 +1,4 @@ export function add",
      " export function add(a: number, b: number) {",
      "-  return a + b;",
      "+  const sum = a + b;",
      "+  return sum;",
      " }",
      "",
    ].join("\n");

    const files = parseUnifiedDiff(raw, { section: "unstaged", maxLinesPerFile: 400 });
    assert.equal(files.length, 1);
    const file = files[0];
    assert.ok(file);
    assert.equal(file.path, "src/math.ts");
    assert.equal(file.added, 2);
    assert.equal(file.removed, 1);
    assert.equal(file.truncated, false);
    assert.equal(file.hunks.length, 1);

    const hunk = file.hunks[0];
    assert.ok(hunk);
    assert.equal(hunk.lines[1]?.kind, "del");
    assert.equal(hunk.lines[1]?.oldLine, 2);
    assert.equal(hunk.lines[2]?.kind, "add");
    assert.equal(hunk.lines[2]?.newLine, 2);
    assert.ok(hunk.patch.includes("--- a/src/math.ts\n+++ b/src/math.ts\n@@ -1,3 +1,4 @@"));
  });

  it("truncates large diffs cleanly while preserving total counts", () => {
    const body = Array.from({ length: 10 }, (_, idx) => `+line ${idx + 1}`).join("\n");
    const raw = [
      "diff --git a/huge.txt b/huge.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/huge.txt",
      "@@ -0,0 +1,10 @@",
      body,
      "",
    ].join("\n");

    const files = parseUnifiedDiff(raw, { section: "unstaged", maxLinesPerFile: 4 });
    const file = files[0];
    assert.ok(file);
    assert.equal(file.truncated, true);
    assert.equal(file.totalLines, 10);
    assert.equal(file.added, 10);
    assert.equal(file.hunks[0]?.lines.length, 4);
    assert.ok(file.hunks[0]?.patch.includes("diff --git a/huge.txt b/huge.txt"));
    assert.ok(file.hunks[0]?.patch.includes("new file mode 100644"));
  });

  it("preserves deleted file and rename headers in hunk patches", () => {
    const raw = [
      "diff --git a/removed.ts b/removed.ts",
      "deleted file mode 100644",
      "--- a/removed.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const gone = true;",
      "diff --git a/old-name.ts b/new-name.ts",
      "similarity index 80%",
      "rename from old-name.ts",
      "rename to new-name.ts",
      "--- a/old-name.ts",
      "+++ b/new-name.ts",
      "@@ -1 +1 @@",
      "-export const n = 1;",
      "+export const n = 2;",
      "",
    ].join("\n");

    const files = parseUnifiedDiff(raw, { section: "staged", maxLinesPerFile: 400 });
    assert.equal(files.length, 2);
    assert.ok(files[0]?.hunks[0]?.patch.includes("deleted file mode 100644"));
    assert.ok(files[1]?.hunks[0]?.patch.includes("rename from old-name.ts\nrename to new-name.ts"));
  });

  it("handles binary files and pure renames", () => {
    const raw = [
      "diff --git a/img.png b/img.png",
      "Binary files a/img.png and b/img.png differ",
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
      "",
    ].join("\n");

    const files = parseUnifiedDiff(raw, { section: "staged", maxLinesPerFile: 400 });
    assert.equal(files.length, 2);
    assert.equal(files[0]?.binary, true);
    assert.equal(files[0]?.message, "Binary file changed");
    assert.equal(files[1]?.kind, "renamed");
    assert.equal(files[1]?.origPath, "old.ts");
    assert.match(files[1]?.message ?? "", /Renamed from old\.ts/);
  });
});

describe("buildUntrackedFileDiff", () => {
  it("builds synthetic diff lines for text files and detects binary NUL bytes", () => {
    const textDiff = buildUntrackedFileDiff("notes.txt", Buffer.from("one\ntwo\nthree\n"), 2);
    assert.equal(textDiff.binary, false);
    assert.equal(textDiff.truncated, true);
    assert.equal(textDiff.totalLines, 3);
    assert.equal(textDiff.hunks[0]?.lines.length, 2);

    const binDiff = buildUntrackedFileDiff("blob.bin", Buffer.from([0x89, 0x50, 0x00, 0x4e]), 100);
    assert.equal(binDiff.binary, true);
    assert.equal(binDiff.hunks.length, 0);
  });
});
