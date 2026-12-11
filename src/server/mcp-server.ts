import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getUiCapability, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { RepoStatusPayload } from "../domain/git-types.ts";
import {
  applyHunkPatch,
  commitChanges,
  discoverRepos,
  getProjectDiffs,
  getRepoFingerprint,
  getRepoStatus,
  resolveRepoRoot,
  restorePaths,
  stagePaths,
  unstagePaths,
} from "../infrastructure/git-cli.ts";
import { createPrefsStore } from "../infrastructure/prefs-store.ts";

const PLUGIN_VERSION = "1.1.2";
const APP_URI = "ui://git-panel/app.html";
const APP_MIME_TYPE = RESOURCE_MIME_TYPE;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const SAFE_WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const COMMIT_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const APP_ONLY_META = {
  ui: { visibility: ["app"] },
} as const;

const ENTRYPOINT_META = {
  ui: { resourceUri: APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Git Panel" },
      { type: "global", title: "Git Panel" },
    ],
  },
} as const;

type ServerConfig = {
  readonly dataDir: string;
  readonly htmlPath: string;
  readonly scanDirs: ReadonlyArray<string>;
};

function isResolvedDir(value: string | undefined): value is string {
  return Boolean(value && value.length > 0 && value !== "${PLUGIN_DATA}");
}

function parseConfig(argv: ReadonlyArray<string>, env: NodeJS.ProcessEnv): ServerConfig {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const envDataDir = env["PLUGIN_DATA"]?.trim();
  let dataDir = isResolvedDir(envDataDir)
    ? envDataDir
    : join(homedir(), ".gemini", "antigravity", "plugin_data", "git-panel");

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (isResolvedDir(value)) {
        dataDir = value;
      }
    } else if (arg === "--data-dir") {
      const next = argv[i + 1]?.trim();
      if (isResolvedDir(next)) {
        dataDir = next;
        i += 1;
      }
    }
  }

  const htmlPath = env["GIT_PANEL_HTML"]?.trim() || join(currentDir, "app.html");
  const rawScanDirs = env["GIT_PANEL_SCAN_DIRS"]?.trim() ?? "";
  const scanDirs = rawScanDirs
    ? rawScanDirs
        .split(delimiter)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return { dataDir, htmlPath, scanDirs };
}

function formatStatusPlainText(status: RepoStatusPayload): string {
  const scopeLabel =
    status.scope === "branch" && status.baseBranch
      ? `branch vs ${status.baseBranch}`
      : status.scope;
  const header = `${status.repoName} (${status.branch.head}, ${scopeLabel}): ${status.totalFiles} changed files (+${status.totalAdded} -${status.totalRemoved})`;
  if (status.entries.length === 0) {
    return header;
  }
  const preview = status.entries.slice(0, 30).map((entry) => {
    const flags = [
      entry.stagedKind ? `S:${entry.stagedKind[0]}` : null,
      entry.unstagedKind ? `U:${entry.unstagedKind[0]}` : null,
    ]
      .filter(Boolean)
      .join(",");
    return `- [${flags || "changed"}] ${entry.path}`;
  });
  const suffix =
    status.entries.length > preview.length
      ? [`... and ${status.entries.length - preview.length} more files`]
      : [];
  return [header, ...preview, ...suffix].join("\n");
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

async function readWorkspaceRoots(server: McpServer): Promise<ReadonlyArray<string>> {
  try {
    const res = await server.server.listRoots();
    const paths: string[] = [];
    for (const root of res.roots) {
      if (root.uri.startsWith("file://")) {
        paths.push(fileURLToPath(root.uri));
      }
    }
    return paths;
  } catch {
    return [];
  }
}

async function main(): Promise<void> {
  const config = parseConfig(process.argv.slice(2), process.env);
  const prefsStore = createPrefsStore(config.dataDir);

  const server = new McpServer(
    { name: "git-panel", version: PLUGIN_VERSION },
    { capabilities: { resources: {}, tools: {} } },
  );

  server.registerResource(
    "Git Panel App",
    APP_URI,
    {
      mimeType: APP_MIME_TYPE,
      description: "Zed-style Git changes tree and stacked project diff interface.",
      _meta: {
        ui: { prefersBorder: false },
      },
    },
    async () => {
      const html = await readFile(config.htmlPath, "utf8");
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: { prefersBorder: false },
            },
          },
        ],
      };
    },
  );

  server.registerTool(
    "open_git_panel",
    {
      title: "Git Panel",
      description:
        "Open the Zed-style Git Panel with collapsible Staged/Unstaged groups, compact directory tree, and stacked project diff.",
      inputSchema: {
        repoPath: z
          .string()
          .optional()
          .describe("Optional path to a Git repository, worktree, or subdirectory."),
        scope: z
          .enum(["uncommitted", "branch"])
          .optional()
          .describe("Diff scope: uncommitted working-tree changes or branch diff against base."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: ENTRYPOINT_META,
    },
    async (args) => {
      try {
        const [prefs, workspaceRoots] = await Promise.all([
          prefsStore.load(),
          readWorkspaceRoots(server),
        ]);

        let activeRepo: string | null = null;
        if (args.repoPath) {
          activeRepo = await resolveRepoRoot(args.repoPath);
        } else if (workspaceRoots.length > 0) {
          for (const ws of workspaceRoots) {
            try {
              activeRepo = await resolveRepoRoot(ws);
              break;
            } catch {
              // Workspace root is not a Git repository.
            }
          }
        }
        if (!activeRepo && prefs.activeRepo) {
          try {
            activeRepo = await resolveRepoRoot(prefs.activeRepo);
          } catch {
            // Persisted repo no longer exists.
          }
        }

        const nextRecent: Record<string, number> = { ...prefs.recentRepos };
        if (activeRepo) {
          nextRecent[activeRepo] = Date.now();
        }
        const effectiveScope = args.scope ?? prefs.scope;
        const effectivePrefs = await prefsStore.save({
          scope: effectiveScope,
          activeRepo,
          recentRepos: nextRecent,
        });

        const uiCap = getUiCapability(server.server.getClientCapabilities());
        const hasUi = Boolean(uiCap && (!uiCap.mimeTypes || uiCap.mimeTypes.includes(APP_MIME_TYPE)));
        if (!hasUi) {
          if (activeRepo) {
            const status = await getRepoStatus(activeRepo, effectiveScope, effectivePrefs.baseBranch);
            return {
              content: [{ type: "text", text: formatStatusPlainText(status) }],
              structuredContent: {
                repos: [],
                activeRepo,
                prefs: effectivePrefs,
                status,
              },
            };
          }
          return {
            content: [
              {
                type: "text",
                text: "No Git repository found. Pass repoPath to inspect a repository.",
              },
            ],
            structuredContent: {
              repos: [],
              activeRepo: null,
              prefs: effectivePrefs,
              status: null,
            },
          };
        }

        const summary = activeRepo
          ? `Opened Git Panel for ${basename(activeRepo)} (${effectiveScope}).`
          : "Opened Git Panel.";

        // Return fast on UI hosts so the iframe mounts immediately; the app hydrates asynchronously.
        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            repos: [],
            activeRepo,
            prefs: effectivePrefs,
            status: null,
          },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_list_repos",
    {
      title: "List discovered Git repositories and worktrees",
      description: "Scans workspace roots and configured project roots for repositories and worktrees.",
      inputSchema: {
        extraPath: z.string().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const [prefs, workspaceRoots] = await Promise.all([
          prefsStore.load(),
          readWorkspaceRoots(server),
        ]);
        const repos = await discoverRepos({
          ...(args.extraPath ? { extraCandidates: [args.extraPath] } : {}),
          workspaceRoots,
          extraScanDirs: config.scanDirs,
          recentRepos: prefs.recentRepos,
        });
        const summary =
          repos.length === 0
            ? "0 repos"
            : [
                `${repos.length} repos`,
                ...repos
                  .slice(0, 20)
                  .map((r) => `- ${r.name} (${r.branch}, ${r.changedCount} changed): ${r.path}`),
              ].join("\n");
        return {
          content: [{ type: "text", text: summary }],
          structuredContent: { repos },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_get_status",
    {
      title: "Get repository Git status",
      description: "Returns branch metadata, parsed status entries, and diff stats.",
      inputSchema: {
        repoPath: z.string(),
        scope: z.enum(["uncommitted", "branch"]).default("uncommitted"),
        baseBranch: z.string().nullable().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const status = await getRepoStatus(args.repoPath, args.scope, args.baseBranch ?? null);
        const prefs = await prefsStore.load();
        await prefsStore.save({
          recentRepos: {
            ...prefs.recentRepos,
            [status.repoPath]: Date.now(),
          },
        });
        return {
          content: [{ type: "text", text: formatStatusPlainText(status) }],
          structuredContent: status,
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_get_fingerprint",
    {
      title: "Get repository status fingerprint",
      description: "Fast hash of HEAD and working-tree status for live auto-refresh.",
      inputSchema: {
        repoPath: z.string(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const fingerprint = await getRepoFingerprint(args.repoPath);
        return {
          content: [{ type: "text", text: fingerprint }],
          structuredContent: { fingerprint },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_get_diff",
    {
      title: "Get project unified diffs",
      description: "Returns parsed unified diffs and hunk patches for the repository.",
      inputSchema: {
        repoPath: z.string(),
        scope: z.enum(["uncommitted", "branch"]).default("uncommitted"),
        baseBranch: z.string().nullable().optional(),
        section: z.enum(["staged", "unstaged", "branch", "all"]).optional(),
        paths: z.array(z.string()).optional(),
        includePaths: z.array(z.string()).optional(),
        maxLinesPerFile: z.number().int().min(0).default(400),
        maxFiles: z.number().int().min(1).max(200).optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const result = await getProjectDiffs(args.repoPath, {
          scope: args.scope,
          baseBranch: args.baseBranch ?? null,
          ...(args.section !== undefined ? { section: args.section } : {}),
          ...(args.paths !== undefined ? { paths: args.paths } : {}),
          ...(args.includePaths !== undefined ? { includePaths: args.includePaths } : {}),
          ...(args.maxFiles !== undefined ? { maxFiles: args.maxFiles } : {}),
          maxLinesPerFile: args.maxLinesPerFile,
        });
        return {
          content: [{ type: "text", text: `${result.diffs.length} file diffs` }],
          structuredContent: result,
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_stage",
    {
      title: "Stage paths",
      description: "Stages specified file paths or all working-tree changes.",
      inputSchema: {
        repoPath: z.string(),
        paths: z.array(z.string()).default([]),
      },
      annotations: SAFE_WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        await stagePaths(args.repoPath, args.paths);
        return {
          content: [{ type: "text", text: "Staged" }],
          structuredContent: { ok: true },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_unstage",
    {
      title: "Unstage paths",
      description: "Unstages specified file paths (including rename origins) or all staged changes.",
      inputSchema: {
        repoPath: z.string(),
        paths: z.array(z.string()).default([]),
      },
      annotations: SAFE_WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        await unstagePaths(args.repoPath, args.paths);
        return {
          content: [{ type: "text", text: "Unstaged" }],
          structuredContent: { ok: true },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_stage_hunk",
    {
      title: "Stage, unstage, or discard a single diff hunk",
      description: "Applies a single unified diff hunk patch to the index or reverses it in the working tree.",
      inputSchema: {
        repoPath: z.string(),
        patch: z.string(),
        direction: z.enum(["stage", "unstage", "discard"]),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        await applyHunkPatch(args.repoPath, args.patch, args.direction);
        const verb =
          args.direction === "discard"
            ? "discarded"
            : args.direction === "unstage"
              ? "unstaged"
              : "staged";
        return {
          content: [{ type: "text", text: `Hunk ${verb}` }],
          structuredContent: { ok: true },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_restore",
    {
      title: "Restore working-tree paths",
      description: "Discards unstaged working-tree edits for the given paths.",
      inputSchema: {
        repoPath: z.string(),
        paths: z.array(z.string()).default([]),
        includeUntracked: z.boolean().default(false),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        await restorePaths(args.repoPath, args.paths, {
          includeUntracked: args.includeUntracked,
        });
        return {
          content: [{ type: "text", text: "Restored" }],
          structuredContent: { ok: true },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_commit",
    {
      title: "Commit or amend changes",
      description: "Creates a new commit or amends the latest commit with the given message.",
      inputSchema: {
        repoPath: z.string(),
        message: z.string(),
        amend: z.boolean().default(false),
        stageAllTracked: z.boolean().default(false),
      },
      annotations: COMMIT_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const output = await commitChanges(args.repoPath, args.message, {
          amend: args.amend,
          stageAllTracked: args.stageAllTracked,
        });
        return {
          content: [{ type: "text", text: output || "Committed" }],
          structuredContent: { ok: true, output },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "app_save_prefs",
    {
      title: "Persist UI preferences",
      description: "Saves view mode, grouping, diff style, and collapsed state.",
      inputSchema: {
        view: z.enum(["tree", "list"]).optional(),
        groupBy: z.enum(["staged-unstaged", "tracked-untracked", "none"]).optional(),
        diffStyle: z.enum(["unified", "split"]).optional(),
        scope: z.enum(["uncommitted", "branch"]).optional(),
        activeRepo: z.string().nullable().optional(),
        baseBranch: z.string().nullable().optional(),
        collapsedSections: z.array(z.string()).optional(),
        collapsedDirs: z.array(z.string()).optional(),
        commitDrafts: z.record(z.string(), z.string()).optional(),
      },
      annotations: SAFE_WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const patch: Record<string, unknown> = {};
        if (args.view !== undefined) patch["view"] = args.view;
        if (args.groupBy !== undefined) patch["groupBy"] = args.groupBy;
        if (args.diffStyle !== undefined) patch["diffStyle"] = args.diffStyle;
        if (args.scope !== undefined) patch["scope"] = args.scope;
        if (args.activeRepo !== undefined) patch["activeRepo"] = args.activeRepo;
        if (args.baseBranch !== undefined) patch["baseBranch"] = args.baseBranch;
        if (args.collapsedSections !== undefined) patch["collapsedSections"] = args.collapsedSections;
        if (args.collapsedDirs !== undefined) patch["collapsedDirs"] = args.collapsedDirs;
        if (args.commitDrafts !== undefined) patch["commitDrafts"] = args.commitDrafts;
        const saved = await prefsStore.save(patch);
        return {
          content: [{ type: "text", text: "Saved preferences" }],
          structuredContent: saved,
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

void main();
