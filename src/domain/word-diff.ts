export type InlineSegment = {
  readonly text: string;
  readonly changed: boolean;
};

export type InlineDiffPair = {
  readonly delSegments: ReadonlyArray<InlineSegment>;
  readonly addSegments: ReadonlyArray<InlineSegment>;
};

export type LineMatch = {
  readonly delIndex: number;
  readonly addIndex: number;
};

const MAX_LINE_CHARS = 600;
const MAX_TOKENS = 160;
const MAX_PAIR_BLOCK = 64;
const MIN_LINE_SIMILARITY = 0.42;

function tokenize(line: string): ReadonlyArray<string> {
  // Split into identifiers/numbers, whitespace runs, and single punctuation chars.
  const matches = line.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g);
  return matches ?? (line.length > 0 ? [line] : []);
}

function tokenizeNonWhitespace(line: string): ReadonlyArray<string> {
  if (line.length > MAX_LINE_CHARS) {
    return [];
  }
  return line.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) ?? [];
}

function tokenBag(tokens: ReadonlyArray<string>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const tok of tokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  return counts;
}

function lineSimilarity(
  aCount: number,
  aBag: ReadonlyMap<string, number>,
  bCount: number,
  bBag: ReadonlyMap<string, number>,
): number {
  if (aCount === 0 || bCount === 0) {
    return 0;
  }
  let common = 0;
  for (const [tok, ca] of aBag) {
    const cb = bBag.get(tok);
    if (cb !== undefined) {
      common += ca < cb ? ca : cb;
    }
  }
  return (2 * common) / (aCount + bCount);
}

/**
 * Monotonically pairs deleted and added lines within a contiguous change block
 * using token-level Sørensen–Dice similarity so unrelated insertions/deletions
 * are never falsely word-diffed together.
 */
export function pairChangedLines(
  dels: ReadonlyArray<string>,
  adds: ReadonlyArray<string>,
): ReadonlyArray<LineMatch> {
  const m = dels.length;
  const n = adds.length;
  if (m === 0 || n === 0 || m > MAX_PAIR_BLOCK || n > MAX_PAIR_BLOCK) {
    return [];
  }

  const delToks = dels.map(tokenizeNonWhitespace);
  const addToks = adds.map(tokenizeNonWhitespace);
  const delBags = delToks.map(tokenBag);
  const addBags = addToks.map(tokenBag);

  const scores: Float64Array[] = Array.from({ length: m }, (_, i) => {
    const row = new Float64Array(n);
    const aLen = delToks[i]?.length ?? 0;
    const aBag = delBags[i];
    if (!aBag || aLen === 0) {
      return row;
    }
    for (let j = 0; j < n; j += 1) {
      const bLen = addToks[j]?.length ?? 0;
      const bBag = addBags[j];
      if (!bBag || bLen === 0) {
        continue;
      }
      const sim = lineSimilarity(aLen, aBag, bLen, bBag);
      if (sim >= MIN_LINE_SIMILARITY) {
        row[j] = sim;
      }
    }
    return row;
  });

  // DP: dp[i][j] = max sum of similarities for dels[i..] and adds[j..].
  const dp: Float64Array[] = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    const scoreRow = scores[i];
    if (!row || !nextRow || !scoreRow) {
      continue;
    }
    for (let j = n - 1; j >= 0; j -= 1) {
      let best = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      const sim = scoreRow[j] ?? 0;
      if (sim > 0) {
        const paired = sim + (nextRow[j + 1] ?? 0);
        if (paired > best) {
          best = paired;
        }
      }
      row[j] = best;
    }
  }

  const matches: LineMatch[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const sim = scores[i]?.[j] ?? 0;
    const cur = dp[i]?.[j] ?? 0;
    const diag = dp[i + 1]?.[j + 1] ?? 0;
    const down = dp[i + 1]?.[j] ?? 0;
    const right = dp[i]?.[j + 1] ?? 0;

    if (sim > 0 && Math.abs(cur - (sim + diag)) < 1e-9) {
      matches.push({ delIndex: i, addIndex: j });
      i += 1;
      j += 1;
    } else if (down >= right) {
      i += 1;
    } else {
      j += 1;
    }
  }

  return matches;
}

function mergeAdjacent(segments: ReadonlyArray<InlineSegment>): ReadonlyArray<InlineSegment> {
  const merged: InlineSegment[] = [];
  for (const seg of segments) {
    if (seg.text.length === 0) {
      continue;
    }
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === seg.changed) {
      merged[merged.length - 1] = { text: prev.text + seg.text, changed: prev.changed };
    } else {
      merged.push(seg);
    }
  }
  return merged;
}

/**
 * Computes word/token-level intra-line diff highlights between a deleted line
 * and its paired added line using a bounded LCS algorithm.
 */
export function computeInlineWordDiff(oldText: string, newText: string): InlineDiffPair {
  if (
    oldText.length > MAX_LINE_CHARS ||
    newText.length > MAX_LINE_CHARS ||
    oldText.length === 0 ||
    newText.length === 0
  ) {
    return {
      delSegments: oldText.length > 0 ? [{ text: oldText, changed: true }] : [],
      addSegments: newText.length > 0 ? [{ text: newText, changed: true }] : [],
    };
  }

  const a = tokenize(oldText);
  const b = tokenize(newText);

  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) {
    return {
      delSegments: [{ text: oldText, changed: true }],
      addSegments: [{ text: newText, changed: true }],
    };
  }

  // Trim shared prefix and suffix before running DP to keep the matrix tiny.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const m = midA.length;
  const n = midB.length;

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) {
      continue;
    }
    for (let j = n - 1; j >= 0; j -= 1) {
      if (midA[i] === midB[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const delSegs: InlineSegment[] = [];
  const addSegs: InlineSegment[] = [];

  for (let i = 0; i < prefix; i += 1) {
    const tok = a[i] ?? "";
    delSegs.push({ text: tok, changed: false });
    addSegs.push({ text: tok, changed: false });
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      const tok = midA[i] ?? "";
      delSegs.push({ text: tok, changed: false });
      addSegs.push({ text: tok, changed: false });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      delSegs.push({ text: midA[i] ?? "", changed: true });
      i += 1;
    } else {
      addSegs.push({ text: midB[j] ?? "", changed: true });
      j += 1;
    }
  }
  while (i < m) {
    delSegs.push({ text: midA[i] ?? "", changed: true });
    i += 1;
  }
  while (j < n) {
    addSegs.push({ text: midB[j] ?? "", changed: true });
    j += 1;
  }

  for (let k = 0; k < suffix; k += 1) {
    const tok = a[a.length - suffix + k] ?? "";
    delSegs.push({ text: tok, changed: false });
    addSegs.push({ text: tok, changed: false });
  }

  return {
    delSegments: mergeAdjacent(delSegs),
    addSegments: mergeAdjacent(addSegs),
  };
}
