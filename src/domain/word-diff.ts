export type InlineSegment = {
  readonly text: string;
  readonly changed: boolean;
};

export type InlineDiffPair = {
  readonly delSegments: ReadonlyArray<InlineSegment>;
  readonly addSegments: ReadonlyArray<InlineSegment>;
};

const MAX_LINE_CHARS = 600;
const MAX_TOKENS = 160;

function tokenize(line: string): ReadonlyArray<string> {
  // Split into identifiers/numbers, whitespace runs, and single punctuation chars.
  const matches = line.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g);
  return matches ?? (line.length > 0 ? [line] : []);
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
