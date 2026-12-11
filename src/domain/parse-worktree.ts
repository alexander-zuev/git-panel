export type ParsedWorktree = {
  readonly path: string;
  readonly head: string | null;
  readonly branch: string;
  readonly detached: boolean;
  readonly prunable: boolean;
  readonly bare: boolean;
};

/**
 * Parses `git worktree list --porcelain` into structured worktree records,
 * preserving detached/bare/prunable flags so stale worktrees are filtered out.
 */
export function parseWorktreeListPorcelain(raw: string): ReadonlyArray<ParsedWorktree> {
  const blocks = raw
    .split(/(?:\r?\n){2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);

  const out: ParsedWorktree[] = [];

  for (const block of blocks) {
    let path = "";
    let head: string | null = null;
    let branch = "HEAD";
    let detached = false;
    let prunable = false;
    let bare = false;

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        path = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        detached = true;
      } else if (line === "bare") {
        bare = true;
      } else if (line.startsWith("prunable")) {
        prunable = true;
      }
    }

    if (path.length === 0) {
      continue;
    }

    if (detached && branch === "HEAD") {
      branch = head ? `HEAD @ ${head.slice(0, 7)}` : "HEAD (detached)";
    }

    out.push({ path, head, branch, detached, prunable, bare });
  }

  return out;
}
