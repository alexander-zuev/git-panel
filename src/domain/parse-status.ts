import { ZERO_STAT, type BranchInfo, type ChangeKind, type DiffStat, type StatusEntry } from "./git-types.ts";

export type RawStatusEntry = {
  readonly path: string;
  readonly origPath: string | null;
  readonly stagedKind: ChangeKind | null;
  readonly unstagedKind: ChangeKind | null;
  readonly tracked: boolean;
  readonly conflicted: boolean;
  readonly submodule: boolean;
};

export type ParsedPorcelainV2 = {
  readonly branch: BranchInfo;
  readonly entries: ReadonlyArray<RawStatusEntry>;
};

function mapPorcelainCode(code: string): ChangeKind | null {
  switch (code) {
    case "M":
      return "modified";
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    case ".":
    case " ":
      return null;
    default:
      return "modified";
  }
}

/**
 * Parses `git status --porcelain=v2 -z --branch --untracked-files=all`.
 * Handles NUL-delimited paths (spaces, quotes, unicode), renames, conflicts,
 * detached HEAD, and unborn repositories.
 */
export function parsePorcelainV2(raw: string, mergeState: string | null = null): ParsedPorcelainV2 {
  const tokens = raw.split("\0");
  let head = "HEAD";
  let detached = false;
  let unborn = false;
  let oid: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const entries: RawStatusEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) {
      continue;
    }

    if (token.startsWith("# ")) {
      if (token.startsWith("# branch.oid ")) {
        const val = token.slice("# branch.oid ".length);
        if (val === "(initial)") {
          unborn = true;
          oid = null;
        } else {
          oid = val;
        }
      } else if (token.startsWith("# branch.head ")) {
        const val = token.slice("# branch.head ".length);
        if (val === "(detached)") {
          detached = true;
          head = oid ? `HEAD @ ${oid.slice(0, 7)}` : "HEAD (detached)";
        } else {
          head = val;
        }
      } else if (token.startsWith("# branch.upstream ")) {
        upstream = token.slice("# branch.upstream ".length);
      } else if (token.startsWith("# branch.ab ")) {
        const match = /\+(\d+)\s+-(\d+)/.exec(token.slice("# branch.ab ".length));
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }

    if (token.startsWith("? ")) {
      const filePath = token.slice(2);
      if (filePath.length > 0) {
        entries.push({
          path: filePath,
          origPath: null,
          stagedKind: null,
          unstagedKind: "untracked",
          tracked: false,
          conflicted: false,
          submodule: false,
        });
      }
      continue;
    }

    if (token.startsWith("! ")) {
      continue;
    }

    // Format: 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    if (token.startsWith("1 ")) {
      const parts = splitFirstFields(token, 8);
      if (!parts) {
        continue;
      }
      const xy = parts[1] ?? "..";
      const sub = parts[2] ?? "N...";
      const filePath = parts[8] ?? "";
      if (filePath.length === 0) {
        continue;
      }
      entries.push({
        path: filePath,
        origPath: null,
        stagedKind: mapPorcelainCode(xy[0] ?? "."),
        unstagedKind: mapPorcelainCode(xy[1] ?? "."),
        tracked: true,
        conflicted: false,
        submodule: sub.startsWith("S"),
      });
      continue;
    }

    // Format: 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
    if (token.startsWith("2 ")) {
      const parts = splitFirstFields(token, 9);
      const origPath = tokens[i + 1] ?? null;
      i += 1;
      if (!parts) {
        continue;
      }
      const xy = parts[1] ?? "..";
      const sub = parts[2] ?? "N...";
      const filePath = parts[9] ?? "";
      if (filePath.length === 0) {
        continue;
      }
      entries.push({
        path: filePath,
        origPath: origPath && origPath.length > 0 ? origPath : null,
        stagedKind: mapPorcelainCode(xy[0] ?? "."),
        unstagedKind: mapPorcelainCode(xy[1] ?? "."),
        tracked: true,
        conflicted: false,
        submodule: sub.startsWith("S"),
      });
      continue;
    }

    // Format: u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    if (token.startsWith("u ")) {
      const parts = splitFirstFields(token, 10);
      if (!parts) {
        continue;
      }
      const sub = parts[2] ?? "N...";
      const filePath = parts[10] ?? "";
      if (filePath.length === 0) {
        continue;
      }
      entries.push({
        path: filePath,
        origPath: null,
        stagedKind: null,
        unstagedKind: "conflicted",
        tracked: true,
        conflicted: true,
        submodule: sub.startsWith("S"),
      });
    }
  }

  return {
    branch: {
      head,
      detached,
      unborn,
      oid,
      upstream,
      ahead,
      behind,
      mergeState,
    },
    entries,
  };
}

/**
 * Splits the first `spaceCount` space-delimited fields and keeps the remainder
 * intact so paths containing spaces are never broken.
 */
function splitFirstFields(line: string, spaceCount: number): ReadonlyArray<string> | null {
  const fields: string[] = [];
  let start = 0;
  for (let count = 0; count < spaceCount; count += 1) {
    const idx = line.indexOf(" ", start);
    if (idx === -1) {
      return null;
    }
    fields.push(line.slice(start, idx));
    start = idx + 1;
  }
  fields.push(line.slice(start));
  return fields;
}

/**
 * Parses `git diff --numstat -z` output into a path -> DiffStat map.
 * Supports binary entries (`-\t-\tpath`) and NUL-separated renames
 * (`added\tremoved\t\0origPath\0newPath`).
 */
export function parseNumstatZ(raw: string): Map<string, DiffStat> {
  const stats = new Map<string, DiffStat>();
  const tokens = raw.split("\0");

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) {
      continue;
    }
    const firstTab = token.indexOf("\t");
    if (firstTab === -1) {
      continue;
    }
    const secondTab = token.indexOf("\t", firstTab + 1);
    if (secondTab === -1) {
      continue;
    }

    const addedRaw = token.slice(0, firstTab);
    const removedRaw = token.slice(firstTab + 1, secondTab);
    const pathPart = token.slice(secondTab + 1);

    const binary = addedRaw === "-" || removedRaw === "-";
    const stat: DiffStat = binary
      ? { added: 0, removed: 0, binary: true }
      : {
          added: Number.parseInt(addedRaw, 10) || 0,
          removed: Number.parseInt(removedRaw, 10) || 0,
          binary: false,
        };

    if (pathPart.length === 0) {
      // Rename entry: next two NUL tokens are origPath and newPath.
      const newPath = tokens[i + 2];
      i += 2;
      if (newPath && newPath.length > 0) {
        stats.set(newPath, stat);
      }
    } else {
      stats.set(pathPart, stat);
    }
  }

  return stats;
}

/**
 * Parses `git diff --name-status -z <base>...HEAD` for branch comparison mode.
 */
export function parseBranchNameStatusZ(
  raw: string,
  numstats: ReadonlyMap<string, DiffStat>,
): ReadonlyArray<StatusEntry> {
  const tokens = raw.split("\0");
  const entries: StatusEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const statusToken = tokens[i];
    if (!statusToken) {
      continue;
    }
    const code = statusToken[0] ?? "M";
    if (code === "R" || code === "C") {
      const origPath = tokens[i + 1] ?? null;
      const newPath = tokens[i + 2] ?? "";
      i += 2;
      if (newPath.length === 0) {
        continue;
      }
      const stat = numstats.get(newPath) ?? ZERO_STAT;
      entries.push({
        path: newPath,
        origPath,
        stagedKind: null,
        unstagedKind: code === "R" ? "renamed" : "copied",
        stagedStat: ZERO_STAT,
        unstagedStat: stat,
        tracked: true,
        conflicted: false,
        submodule: false,
      });
    } else {
      const filePath = tokens[i + 1] ?? "";
      i += 1;
      if (filePath.length === 0) {
        continue;
      }
      const kind = mapPorcelainCode(code) ?? "modified";
      const stat = numstats.get(filePath) ?? ZERO_STAT;
      entries.push({
        path: filePath,
        origPath: null,
        stagedKind: null,
        unstagedKind: kind,
        stagedStat: ZERO_STAT,
        unstagedStat: stat,
        tracked: true,
        conflicted: false,
        submodule: false,
      });
    }
  }

  return entries;
}

/**
 * Joins parsed porcelain entries with staged, unstaged, and untracked diff stats.
 */
export function mergeStatusWithStats(
  rawEntries: ReadonlyArray<RawStatusEntry>,
  stagedStats: ReadonlyMap<string, DiffStat>,
  unstagedStats: ReadonlyMap<string, DiffStat>,
  untrackedStats: ReadonlyMap<string, DiffStat>,
): ReadonlyArray<StatusEntry> {
  return rawEntries.map((entry) => {
    const stagedStat = entry.stagedKind ? (stagedStats.get(entry.path) ?? ZERO_STAT) : ZERO_STAT;
    const unstagedStat = entry.unstagedKind
      ? entry.tracked
        ? (unstagedStats.get(entry.path) ?? ZERO_STAT)
        : (untrackedStats.get(entry.path) ?? ZERO_STAT)
      : ZERO_STAT;

    return {
      ...entry,
      stagedStat,
      unstagedStat,
    };
  });
}
