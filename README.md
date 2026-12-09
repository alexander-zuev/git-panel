# Git Panel

A Zed-style Git panel and stacked project diff plugin (MCP App) for [Google Antigravity](https://antigravity.google).

![Git Panel showing stacked project diff, word-level highlights, compact directory tree, and worktree switcher](assets/screenshot.png)

## Features

- **Zed-style Changes panel:** Switch between `Tree` (compact single-child directory paths with vertical guides) and `List` views.
- **Flexible grouping:** Group files by `Staged & Unstaged` (collapsible sections with counts), `Tracked & Untracked`, or `None`. Partially staged files (`MM`) appear in both `Staged` and `Unstaged` with separate line counts.
- **Tri-state staging checkboxes:** Stage or unstage individual files, entire folders, or whole sections in one click, plus per-hunk `Stage Hunk`, `Unstage Hunk`, and `Discard Hunk` inside the diff view.
- **Stacked Project Diff with tabs:** Browse `Uncommitted Changes`, `Unstaged Changes`, `Staged Changes`, branch diffs (`Branch vs <base>`), and single-file diff tabs (`Cmd/Ctrl+click` or right-click → `Open File Diff`).
- **Syntax highlighting & word-level diffs:** Dual-side Shiki syntax highlighting (20 bundled languages, zero WASM) layered cleanly with similarity-paired intra-line word highlights, Unified/Split layouts, `p`/`n` hunk navigation, scroll sync, and auto-collapse on stage.
- **Worktree-aware switcher:** Discovers linked Git worktrees (`git worktree list`), groups repos into **Active** (dirty or open workspace root) and **Inactive / Clean**, sorts by recency, and cycles with `‹` / `›` (`[` / `]`).
- **`/git-panel` slash skill:** Run `/git-panel` inside any project or worktree conversation to open the side pane directly on that conversation's active repository.
- **Large-repo protection:** Handles NUL-delimited filenames (spaces, unicode, renames), binary files, unborn repos, detached HEAD, auto-collapsed huge directories, and 400-line per-file truncation with on-demand `Load Full Diff`.
- **Commit & Amend:** Write commit messages directly in the footer (`⌘Enter`), toggle `Amend`, or open any file in Antigravity's native file tab (`Open File`).

## Install

Requires Node.js 22+ and Git. The repository ships prebuilt `dist/server.mjs` and `dist/app.html` bundles, so no build step is needed after install.

### Option 1: Install with the Antigravity CLI (Recommended)

```bash
agy plugin install https://github.com/alexander-zuev/git-panel
```

### Option 2: Manual global install (no CLI)

```bash
git clone https://github.com/alexander-zuev/git-panel.git ~/.gemini/config/plugins/git-panel
```

Antigravity discovers plugins under `~/.gemini/config/plugins/` automatically. Open **Git Panel** from the left sidebar (full two-pane layout), from the side pane **+ → Plugins → Git Panel** menu, or by typing `/git-panel` in any project conversation.

## Configuration

By default, the repository switcher scans active MCP workspace roots plus existing `~/projects`, `~/code`, `~/dev`, `~/src`, and `~/workspace` directories (and expands all linked Git worktrees).

To add extra scan directories, set `GIT_PANEL_SCAN_DIRS` (colon-separated paths) in `mcp_config.json`.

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
```

## License

[MIT](LICENSE)
