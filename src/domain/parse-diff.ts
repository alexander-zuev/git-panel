import type { ChangeKind, DiffHunk, DiffLine, DiffSectionKind, FileDiff } from "./git-types.ts";

export type ParseDiffOptions = {
  readonly section: DiffSectionKind;
  readonly maxLinesPerFile: number;
  readonly kindByPath?: ReadonlyMap<string, ChangeKind>;
};

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== "\\") {
      const encoded = Buffer.from(ch ?? "", "utf8");
      for (const b of encoded) {
        bytes.push(b);
      }
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) {
      break;
    }
    if (next >= "0" && next <= "7") {
      const oct = inner.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(Number.parseInt(oct, 8));
        i += 3;
        continue;
      }
    }
    const escapeMap: Record<string, number> = {
      a: 7,
      b: 8,
      t: 9,
      n: 10,
      v: 11,
      f: 12,
      r: 13,
      '"': 34,
      "\\": 92,
    };
    const mapped = escapeMap[next];
    if (mapped !== undefined) {
      bytes.push(mapped);
      i += 1;
    } else {
      const encoded = Buffer.from(next, "utf8");
      for (const b of encoded) {
        bytes.push(b);
      }
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripDiffPrefix(pathToken: string): string {
  const unquoted = unquoteGitPath(pathToken);
  if (unquoted === "/dev/null") {
    return "/dev/null";
  }
  if (unquoted.startsWith("a/") || unquoted.startsWith("b/")) {
    return unquoted.slice(2);
  }
  return unquoted;
}

function parseDiffGitHeader(line: string): { readonly oldPath: string; readonly newPath: string } | null {
  const rest = line.slice("diff --git ".length);
  if (rest.startsWith('"')) {
    let idx = 1;
    while (idx < rest.length) {
      if (rest[idx] === "\\") {
        idx += 2;
        continue;
      }
      if (rest[idx] === '"') {
        idx += 1;
        break;
      }
      idx += 1;
    }
    const first = rest.slice(0, idx);
    const second = rest.slice(idx).trim();
    return { oldPath: stripDiffPrefix(first), newPath: stripDiffPrefix(second) };
  }

  const sepIdx = rest.indexOf(" b/");
  if (sepIdx !== -1) {
    return {
      oldPath: stripDiffPrefix(rest.slice(0, sepIdx)),
      newPath: stripDiffPrefix(rest.slice(sepIdx + 1)),
    };
  }
  const spaceIdx = rest.indexOf(" ");
  if (spaceIdx === -1) {
    return null;
  }
  return {
    oldPath: stripDiffPrefix(rest.slice(0, spaceIdx)),
    newPath: stripDiffPrefix(rest.slice(spaceIdx + 1)),
  };
}

/**
 * Parses unified git diff output into structured per-file hunks and standalone
 * apply-ready hunk patches. Enforces a per-file line budget to prevent UI stalls.
 */
export function parseUnifiedDiff(raw: string, options: ParseDiffOptions): ReadonlyArray<FileDiff> {
  if (raw.trim().length === 0) {
    return [];
  }

  const lines = raw.split("\n");
  const blocks: string[][] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (current) {
        blocks.push(current);
      }
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) {
    blocks.push(current);
  }

  const results: FileDiff[] = [];

  for (const block of blocks) {
    const headerLine = block[0] ?? "";
    const parsedHeader = parseDiffGitHeader(headerLine);
    let oldPath = parsedHeader?.oldPath ?? "";
    let newPath = parsedHeader?.newPath ?? "";
    let renameFrom: string | null = null;
    let renameTo: string | null = null;
    let copyFrom: string | null = null;
    let copyTo: string | null = null;
    let isNewFile = false;
    let isDeletedFile = false;
    let newFileModeLine: string | null = null;
    let deletedFileModeLine: string | null = null;
    let renameFromLine: string | null = null;
    let renameToLine: string | null = null;
    let copyFromLine: string | null = null;
    let copyToLine: string | null = null;
    let binary = false;
    let modeNote: string | null = null;
    let patchHeaderOld = oldPath ? `a/${oldPath}` : "/dev/null";
    let patchHeaderNew = newPath ? `b/${newPath}` : "/dev/null";

    const rawHunks: Array<{
      readonly header: string;
      readonly oldStart: number;
      readonly oldCount: number;
      readonly newStart: number;
      readonly newCount: number;
      readonly rawLines: string[];
    }> = [];

    let activeHunk: (typeof rawHunks)[number] | null = null;

    for (let i = 1; i < block.length; i += 1) {
      const line = block[i] ?? "";

      if (activeHunk === null) {
        if (line.startsWith("new file mode ")) {
          isNewFile = true;
          newFileModeLine = line;
          continue;
        }
        if (line.startsWith("deleted file mode ")) {
          isDeletedFile = true;
          deletedFileModeLine = line;
          continue;
        }
        if (line.startsWith("old mode ")) {
          modeNote = line;
          continue;
        }
        if (line.startsWith("new mode ")) {
          modeNote = modeNote ? `${modeNote} -> ${line}` : line;
          continue;
        }
        if (line.startsWith("rename from ")) {
          renameFrom = unquoteGitPath(line.slice("rename from ".length));
          renameFromLine = line;
          continue;
        }
        if (line.startsWith("rename to ")) {
          renameTo = unquoteGitPath(line.slice("rename to ".length));
          renameToLine = line;
          continue;
        }
        if (line.startsWith("copy from ")) {
          copyFrom = unquoteGitPath(line.slice("copy from ".length));
          copyFromLine = line;
          continue;
        }
        if (line.startsWith("copy to ")) {
          copyTo = unquoteGitPath(line.slice("copy to ".length));
          copyToLine = line;
          continue;
        }
        if (line.startsWith("Binary files ") || line === "GIT binary patch") {
          binary = true;
          continue;
        }
        if (line.startsWith("--- ")) {
          patchHeaderOld = line.slice(4);
          const stripped = stripDiffPrefix(patchHeaderOld);
          if (stripped !== "/dev/null") {
            oldPath = stripped;
          }
          continue;
        }
        if (line.startsWith("+++ ")) {
          patchHeaderNew = line.slice(4);
          const stripped = stripDiffPrefix(patchHeaderNew);
          if (stripped !== "/dev/null") {
            newPath = stripped;
          }
          continue;
        }
      }

      const hunkMatch = HUNK_HEADER_RE.exec(line);
      if (hunkMatch) {
        activeHunk = {
          header: line,
          oldStart: Number.parseInt(hunkMatch[1] ?? "0", 10),
          oldCount: hunkMatch[2] === undefined ? 1 : Number.parseInt(hunkMatch[2], 10),
          newStart: Number.parseInt(hunkMatch[3] ?? "0", 10),
          newCount: hunkMatch[4] === undefined ? 1 : Number.parseInt(hunkMatch[4], 10),
          rawLines: [],
        };
        rawHunks.push(activeHunk);
        continue;
      }

      if (activeHunk) {
        // Ignore trailing empty split element after final newline.
        if (i === block.length - 1 && line === "") {
          continue;
        }
        activeHunk.rawLines.push(line);
      }
    }

    const filePath = renameTo ?? copyTo ?? (newPath && newPath !== "/dev/null" ? newPath : oldPath);
    if (!filePath) {
      continue;
    }
    const origPath = renameFrom ?? copyFrom ?? (oldPath && oldPath !== filePath ? oldPath : null);
    const kind: ChangeKind =
      options.kindByPath?.get(filePath) ??
      (renameFrom
        ? "renamed"
        : copyFrom
          ? "copied"
          : isNewFile
            ? "added"
            : isDeletedFile
              ? "deleted"
              : "modified");

    let added = 0;
    let removed = 0;
    let totalLines = 0;
    let emittedLines = 0;
    let truncated = false;
    const hunks: DiffHunk[] = [];

    for (let hIdx = 0; hIdx < rawHunks.length; hIdx += 1) {
      const rawHunk = rawHunks[hIdx];
      if (!rawHunk) {
        continue;
      }
      totalLines += rawHunk.rawLines.length;
      for (const rawLine of rawHunk.rawLines) {
        if (rawLine.startsWith("+")) {
          added += 1;
        } else if (rawLine.startsWith("-")) {
          removed += 1;
        }
      }

      if (truncated) {
        continue;
      }

      let oldLine = rawHunk.oldStart;
      let newLine = rawHunk.newStart;
      const parsedLines: DiffLine[] = [];

      for (const rawLine of rawHunk.rawLines) {
        if (options.maxLinesPerFile > 0 && emittedLines >= options.maxLinesPerFile) {
          truncated = true;
          break;
        }
        if (rawLine.startsWith("+")) {
          parsedLines.push({
            kind: "add",
            oldLine: null,
            newLine,
            text: rawLine.slice(1),
          });
          newLine += 1;
          emittedLines += 1;
        } else if (rawLine.startsWith("-")) {
          parsedLines.push({
            kind: "del",
            oldLine,
            newLine: null,
            text: rawLine.slice(1),
          });
          oldLine += 1;
          emittedLines += 1;
        } else if (rawLine.startsWith("\\")) {
          parsedLines.push({
            kind: "meta",
            oldLine: null,
            newLine: null,
            text: rawLine,
          });
          emittedLines += 1;
        } else {
          parsedLines.push({
            kind: "context",
            oldLine,
            newLine,
            text: rawLine.startsWith(" ") ? rawLine.slice(1) : rawLine,
          });
          oldLine += 1;
          newLine += 1;
          emittedLines += 1;
        }
      }

      const patchHeaderLines: string[] = [];
      if (headerLine.startsWith("diff --git ")) {
        patchHeaderLines.push(headerLine);
      }
      if (newFileModeLine) {
        patchHeaderLines.push(newFileModeLine);
      }
      if (deletedFileModeLine) {
        patchHeaderLines.push(deletedFileModeLine);
      }
      if (renameFromLine && renameToLine) {
        patchHeaderLines.push(renameFromLine, renameToLine);
      }
      if (copyFromLine && copyToLine) {
        patchHeaderLines.push(copyFromLine, copyToLine);
      }
      patchHeaderLines.push(`--- ${patchHeaderOld}`, `+++ ${patchHeaderNew}`);

      const patch = [...patchHeaderLines, rawHunk.header, ...rawHunk.rawLines, ""].join("\n");

      hunks.push({
        id: `${options.section}:${filePath}:h${hIdx}`,
        header: rawHunk.header,
        oldStart: rawHunk.oldStart,
        oldCount: rawHunk.oldCount,
        newStart: rawHunk.newStart,
        newCount: rawHunk.newCount,
        lines: parsedLines,
        patch,
      });
    }

    let message: string | null = null;
    if (binary) {
      message = "Binary file changed";
    } else if (hunks.length === 0) {
      if (renameFrom) {
        message = `Renamed from ${renameFrom} with no content changes`;
      } else if (copyFrom) {
        message = `Copied from ${copyFrom} with no content changes`;
      } else if (modeNote) {
        message = `File mode changed (${modeNote})`;
      } else if (isNewFile) {
        message = "Empty file created";
      } else if (isDeletedFile) {
        message = "Empty file deleted";
      }
    }

    results.push({
      key: `${options.section}:${filePath}`,
      path: filePath,
      origPath,
      section: options.section,
      kind,
      binary,
      truncated,
      totalLines,
      added,
      removed,
      hunks,
      message,
    });
  }

  return results;
}

/**
 * Builds a synthetic unified FileDiff for an untracked file so it appears
 * seamlessly inside the stacked Project Diff view.
 */
export function buildUntrackedFileDiff(
  filePath: string,
  content: Buffer,
  maxLinesPerFile: number,
): FileDiff {
  const sampleLen = Math.min(content.length, 8192);
  let binary = false;
  for (let i = 0; i < sampleLen; i += 1) {
    if (content[i] === 0) {
      binary = true;
      break;
    }
  }

  if (binary) {
    return {
      key: `unstaged:${filePath}`,
      path: filePath,
      origPath: null,
      section: "unstaged",
      kind: "untracked",
      binary: true,
      truncated: false,
      totalLines: 0,
      added: 0,
      removed: 0,
      hunks: [],
      message: `Untracked binary file (${content.length.toLocaleString()} bytes)`,
    };
  }

  const text = content.toString("utf8");
  if (text.length === 0) {
    return {
      key: `unstaged:${filePath}`,
      path: filePath,
      origPath: null,
      section: "unstaged",
      kind: "untracked",
      binary: false,
      truncated: false,
      totalLines: 0,
      added: 0,
      removed: 0,
      hunks: [],
      message: "Empty untracked file",
    };
  }

  const rawLines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const totalLines = rawLines.length;
  const limit = maxLinesPerFile > 0 ? Math.min(totalLines, maxLinesPerFile) : totalLines;
  const truncated = totalLines > limit;
  const lines: DiffLine[] = [];

  for (let i = 0; i < limit; i += 1) {
    lines.push({
      kind: "add",
      oldLine: null,
      newLine: i + 1,
      text: rawLines[i] ?? "",
    });
  }

  const hunkHeader = `@@ -0,0 +1,${totalLines} @@`;
  return {
    key: `unstaged:${filePath}`,
    path: filePath,
    origPath: null,
    section: "unstaged",
    kind: "untracked",
    binary: false,
    truncated,
    totalLines,
    added: totalLines,
    removed: 0,
    hunks: [
      {
        id: `unstaged:${filePath}:h0`,
        header: hunkHeader,
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: totalLines,
        lines,
        patch: "",
      },
    ],
    message: null,
  };
}
