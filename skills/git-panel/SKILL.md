---
name: git-panel
description: Open the Zed-style Git Panel in the side pane for the current conversation's active repository, branch, or worktree. Use when the user runs /git-panel or asks to inspect uncommitted changes, staged/unstaged files, or diffs.
---

# Git Panel

Open the Zed-style Git Panel in the side pane pre-targeted to the active workspace repository or worktree.

## Steps

1. Identify the active workspace directory path for this conversation.
   - If the conversation has an active workspace root, pass that exact absolute path as `repoPath`.
   - If the user named a specific repository, branch worktree, or path, pass that path as `repoPath`.
   - If no workspace is active, pass `{}`.
2. Call the MCP tool `open_git_panel` on server `git-panel_git` with `{"repoPath": "<workspace-path>"}` (and optionally `"scope": "branch"` if the user asked for a branch diff).
3. Reply in one short line with the repository name, branch, and changed file count returned by the tool. Do not dump the full diff into chat unless the user asks for a text summary.
