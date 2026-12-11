---
name: git-panel
description: >-
  Open the Zed-style Git Panel in the side pane for the current conversation's
  active repository, branch, or worktree. Use when the user runs /git-panel or
  asks to inspect uncommitted changes, staged/unstaged files, or diffs. Don't
  use for git log searches, branch creation, rebasing, or push/pull commands
  unless the user asks to open Git Panel.
license: MIT
compatibility: Requires Git and Node.js 22+ (Antigravity falls back to bundled Node.js).
---

# Git Panel

Open the Zed-style Git Panel in the side pane pre-targeted to the active workspace repository or worktree.

## Steps

1. Identify the active workspace directory path for this conversation.
   - If the conversation has an active workspace root, pass that exact absolute path as `repoPath`.
   - If the user named a specific repository, branch worktree, or path, pass that path as `repoPath`.
   - If no workspace is active, pass `{}`.
2. Call the MCP tool `open_git_panel` on server `git-panel_git` with `{"repoPath": "<workspace-path>"}` (and optionally `"scope": "branch"` if the user asked for a branch diff).
3. Reply in one short line confirming the repository and scope returned by the tool (or include the brief status summary if the tool returned plain-text status on a non-UI surface). Do not dump the full diff into chat unless the user asks for a text summary.
