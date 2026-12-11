# Git Panel

A Zed-style Git panel and stacked project diff plugin (MCP App) for [Google Antigravity](https://antigravity.google).

![Stacked Unstaged Changes diff with single-column Zed gutter, word-level highlights, hover hunk actions, and compact Staged/Unstaged directory tree](assets/screenshot.png)

## Features

- **Zed-style Changes panel:** Switch between `Tree` (compact single-child directory paths with vertical guides) and `List` views.
- **Flexible grouping:** Group files by `Staged & Unstaged` (collapsible sections with counts), `Tracked & Untracked`, or `None`. Partially staged files (`MM`) appear in both `Staged` and `Unstaged` with separate line counts.
- **Tri-state staging checkboxes:** Stage or unstage individual files, entire folders, or whole sections in one click, plus hover-only `Stage`, `Unstage`, and `Restore` hunk actions inside the diff view.
- **Stacked Project Diff with tabs:** Open `Unstaged Changes` and `Staged Changes` on demand from the tree, inspect `Uncommitted Changes` or `Branch vs <base>`, and `Cmd/Ctrl+click` any file for a pinned single-file diff tab.
- **Syntax highlighting & word-level diffs:** Dual-side Shiki syntax highlighting (20 bundled languages, zero WASM) layered cleanly with similarity-paired intra-line word highlights, soft-wrapped Unified/Split layouts, `p`/`n` hunk navigation, and anchored scroll stability.
- **Worktree-aware switcher:** Discovers linked Git worktrees (`git worktree list`), groups repos into **Active** (dirty or open workspace root) and **Inactive / Clean**, sorts by recency, and cycles with `‹` / `›` (`[` / `]`).
- **`/git-panel` slash skill:** Run `/git-panel` inside any project or worktree conversation to open the side pane directly on that conversation's active repository.
- **Large-repo protection:** Handles NUL-delimited filenames (spaces, unicode, renames), binary files, unborn repos, detached HEAD, auto-collapsed huge directories, independent per-section diff budgets, and 400-line per-file truncation with on-demand `Load Full Diff`.
- **Commit & Amend:** Write commit messages directly in the footer (`⌘Enter`), toggle `Amend`, or click any filename or line number to open the file in Antigravity (`Open File`).

## Screenshots

### Side-by-Side Split Diff & Single-File Tab

`Cmd/Ctrl+click` any file in the tree to pin it in its own tab, switch between Unified and Split layouts, and stage or restore the file from its header or toolbar.

![Split side-by-side diff in a pinned single-file tab showing dual syntax highlighting, inline word diffs, and inline file header actions](assets/screenshot-split-diff.png)

### Worktree Switcher & Branch Diff

Switch across linked Git worktrees and repositories grouped by **Active** (uncommitted changes) and **Inactive / Clean**, or change scope to `Branch vs <base>` to review all commits ahead of the base branch.

![Worktree-aware repository switcher popover showing Active and Inactive groups over a Branch vs main diff](assets/screenshot-worktree-switcher.png)

### Compact Antigravity Side-Pane Mode

In narrow side-pane layouts (`< 760px`), Git Panel switches cleanly between the compact `Changes` tree and a soft-wrapped diff view with a `‹ Changes` back button and zero horizontal scrolling.

![Side-by-side view of Antigravity narrow side-pane mode showing the Changes tree on the left and the soft-wrapped diff view with the Changes back button on the right](assets/screenshot-side-pane.png)

## Install

Requires Git and Node.js 22+ (Antigravity App falls back to its bundled Node.js runtime automatically). The repository ships prebuilt `dist/server.mjs` and `dist/app.html` bundles, so no build step is needed after install.

### Option 1: Install with the Antigravity CLI (Recommended)

```bash
agy plugin install https://github.com/alexander-zuev/git-panel
```

### Option 2: Manual global install (no CLI)

```bash
git clone https://github.com/alexander-zuev/git-panel.git ~/.gemini/config/plugins/git-panel
```

Antigravity discovers plugins under `~/.gemini/config/plugins/` automatically. Open **Git Panel** from the left sidebar (full two-pane layout), from the side pane **+ → Plugins → Git Panel** menu, or by typing `/git-panel` in any project conversation.

## Included Components

- **MCP App views (`ui://git-panel/app.html`):** Opens full-page from **Plugins** in the left sidebar (`global`) or beside the active conversation (`aux_pane`).
- **MCP server (`git-panel_git`):** Exposes `open_git_panel` (returns plain-text Git status on Antigravity CLI and non-UI clients) plus app-only helpers for repository discovery, status, diffs, staging, hunks, restore, and commits.
- **Slash skill (`/git-panel`):** Pre-targets the active conversation's workspace repository or worktree and opens Git Panel in the side pane.

## Example Prompts

- `Open Git Panel for the active repository`
- `Show staged and unstaged changes in Git Panel`
- `Open Git Panel to review the branch diff against main`

## Configuration

By default, the repository switcher scans active MCP workspace roots plus existing `~/projects`, `~/code`, `~/dev`, `~/src`, and `~/workspace` directories (and expands all linked Git worktrees).

To add extra scan directories, set `GIT_PANEL_SCAN_DIRS` in your environment (`:`-separated on macOS/Linux, `;`-separated on Windows). Avoid editing installed plugin files under `~/.gemini/config/plugins/git-panel`, because Antigravity replaces that folder on plugin updates.

## Keyboard Shortcuts

- `↑` / `↓` / `←` / `→` in tree: Navigate files and expand/collapse folders
- `Space` / `Enter` in tree: Stage or unstage the focused row / open file diff
- `[` / `]`: Cycle through Active and Inactive repositories / worktrees
- `n` / `p`: Jump to next / previous diff hunk
- `r`: Refresh repository status and diffs
- `Cmd/Ctrl + Click` on a file: Open a dedicated pinned single-file diff tab
- `Cmd/Ctrl + Enter` in commit box: Commit or amend

## Extending Syntax Highlighting

Git Panel bundles 20 common grammars out of the box (`typescript`, `tsx`, `javascript`, `jsx`, `json`, `jsonc`, `css`, `html`, `markdown`, `python`, `rust`, `go`, `bash`, `yaml`, `sql`, `toml`, `swift`, `dockerfile`, `c`, `cpp`).

To add any of Shiki's 200+ languages from source:

1. Import the grammar from `shiki/langs/<lang>.mjs` in `src/domain/syntax-languages.ts` and add it to `BUNDLED_LANGUAGE_GRAMMARS`.
2. Map its file extensions or basenames in `EXT_TO_LANG` / `BASENAME_TO_LANG`.
3. Run `pnpm build` to rebuild `dist/app.html`.

## Development

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
pnpm validate
```

## License

[MIT](LICENSE)
