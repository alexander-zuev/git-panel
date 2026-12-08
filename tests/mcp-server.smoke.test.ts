import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

describe("bundled MCP server stdio smoke test", () => {
  it("starts dist/server.mjs, serves ui:// resource, and exposes entrypoints and app-only tools", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "git-diff-tree-smoke-"));
    const transport = new StdioClientTransport({
      command: "node",
      args: [join(rootDir, "dist/server.mjs"), `--data-dir=${dataDir}`],
    });
    const client = new Client({ name: "smoke-test", version: "1.0.0" }, {});

    try {
      await client.connect(transport);

      const tools = await client.listTools();
      const openTool = tools.tools.find((t) => t.name === "open_git_diff");
      assert.ok(openTool, "open_git_diff tool must be registered");

      const meta = openTool._meta as Record<string, unknown> | undefined;
      assert.ok(meta, "open_git_diff must declare _meta");
      const uiMeta = meta["ui"] as Record<string, unknown> | undefined;
      assert.equal(uiMeta?.["resourceUri"], "ui://git-diff-tree/app.html");

      const agyMeta = meta["com.google.antigravity/ui"] as
        | { readonly entrypoints?: ReadonlyArray<{ readonly type: string; readonly title: string }> }
        | undefined;
      assert.deepEqual(agyMeta?.entrypoints, [
        { type: "aux_pane", title: "Git Diff" },
        { type: "global", title: "Git Diff" },
      ]);

      const stageTool = tools.tools.find((t) => t.name === "app_stage");
      assert.ok(stageTool, "app_stage tool must be registered");
      const stageUiMeta = (stageTool._meta as Record<string, unknown> | undefined)?.["ui"] as
        | { readonly visibility?: ReadonlyArray<string> }
        | undefined;
      assert.deepEqual(stageUiMeta?.visibility, ["app"]);

      const resources = await client.listResources();
      assert.ok(resources.resources.some((r) => r.uri === "ui://git-diff-tree/app.html"));

      const htmlRes = await client.readResource({ uri: "ui://git-diff-tree/app.html" });
      const first = htmlRes.contents[0];
      assert.ok(first && "text" in first);
      assert.equal(first.mimeType, "text/html;profile=mcp-app");
      assert.ok(first.text.includes("Git Diff Tree"));
      assert.ok(first.text.length > 5000);

      // Call open_git_diff with empty {} just like Antigravity aux_pane / global entrypoints do.
      const callRes = await client.callTool({ name: "open_git_diff", arguments: {} });
      assert.notEqual(callRes.isError, true);
      assert.ok(callRes.structuredContent && typeof callRes.structuredContent === "object");
    } finally {
      await client.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
