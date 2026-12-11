import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

describe("bundled MCP server stdio smoke test", () => {
  it("starts dist/server.mjs, serves ui:// resource, and exposes entrypoints and app-only tools", async () => {
    const manifest = JSON.parse(await readFile(join(rootDir, "plugin.json"), "utf8")) as {
      readonly version: string;
    };
    const realRoot = await realpath(rootDir);
    const dataDir = await mkdtemp(join(tmpdir(), "git-panel-smoke-"));
    const transport = new StdioClientTransport({
      command: "node",
      args: [join(rootDir, "dist/server.mjs"), "--data-dir", "${PLUGIN_DATA}"],
      env: { ...process.env, PLUGIN_DATA: dataDir },
    });
    const client = new Client({ name: "smoke-test", version: "1.0.0" }, {});

    try {
      await client.connect(transport);
      assert.equal(client.getServerVersion()?.version, manifest.version);

      const tools = await client.listTools();
      const openTool = tools.tools.find((t) => t.name === "open_git_panel");
      assert.ok(openTool, "open_git_panel tool must be registered");

      const meta = openTool._meta as Record<string, unknown> | undefined;
      assert.ok(meta, "open_git_panel must declare _meta");
      const uiMeta = meta["ui"] as Record<string, unknown> | undefined;
      assert.equal(uiMeta?.["resourceUri"], "ui://git-panel/app.html");

      const agyMeta = meta["com.google.antigravity/ui"] as
        | { readonly entrypoints?: ReadonlyArray<{ readonly type: string; readonly title: string }> }
        | undefined;
      assert.deepEqual(agyMeta?.entrypoints, [
        { type: "aux_pane", title: "Git Panel" },
        { type: "global", title: "Git Panel" },
      ]);

      const appTools = tools.tools.filter((t) => t.name.startsWith("app_"));
      assert.ok(appTools.length >= 10);
      for (const appTool of appTools) {
        const uiVis = (appTool._meta as { readonly ui?: { readonly visibility?: ReadonlyArray<string> } } | undefined)?.ui?.visibility;
        assert.deepEqual(uiVis, ["app"], `${appTool.name} must be app-only`);
        assert.equal(appTool.annotations?.openWorldHint, false, `${appTool.name} must declare openWorldHint: false`);
      }

      const resources = await client.listResources();
      assert.ok(resources.resources.some((r) => r.uri === "ui://git-panel/app.html"));

      const htmlRes = await client.readResource({ uri: "ui://git-panel/app.html" });
      const first = htmlRes.contents[0];
      assert.ok(first && "text" in first);
      assert.equal(first.mimeType, "text/html;profile=mcp-app");
      assert.ok(first.text.includes("Git Panel"));
      assert.ok(first.text.length > 5000);

      // Call open_git_panel with empty {} just like Antigravity aux_pane / global entrypoints do.
      const callRes = await client.callTool({ name: "open_git_panel", arguments: {} });
      assert.notEqual(callRes.isError, true);
      assert.ok(callRes.structuredContent && typeof callRes.structuredContent === "object");

      // Resource read must include prefersBorder: false metadata and stay under 10 MiB.
      assert.ok(Buffer.byteLength(first.text, "utf8") < 10 * 1024 * 1024);
      const resMeta = (first._meta as { readonly ui?: { readonly prefersBorder?: boolean } } | undefined)?.ui;
      assert.equal(resMeta?.prefersBorder, false);
      assert.equal(openTool.annotations?.readOnlyHint, true);

      // Non-UI client (such as agy CLI) receives plain-text repo status when repoPath is passed.
      const cliRes = await client.callTool({
        name: "open_git_panel",
        arguments: { repoPath: rootDir },
      });
      assert.notEqual(cliRes.isError, true);
      const cliText = (cliRes.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>)[0]?.text ?? "";
      assert.ok(
        cliText.includes(basename(realRoot)),
        `expected repo summary containing ${basename(realRoot)}, got: ${cliText}`,
      );
      const cliStructured = cliRes.structuredContent as { readonly status?: unknown };
      assert.ok(cliStructured.status !== null, "non-UI client should receive populated status");

      // Reject flag-like and whitespace baseBranch values to prevent Git option injection.
      for (const unsafeRef of ["--output=/tmp/evil", "main --stat", "a..b"]) {
        const badRefRes = await client.callTool({
          name: "app_get_diff",
          arguments: { repoPath: rootDir, scope: "branch", baseBranch: unsafeRef },
        });
        assert.equal(badRefRes.isError, true);
        const badText = (badRefRes.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>)[0]?.text ?? "";
        assert.ok(badText.includes("Invalid Git ref"), `expected Invalid Git ref, got: ${badText}`);
      }
    } finally {
      await client.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("returns fast with null status when client advertises MCP Apps UI capability", async () => {
    const realRoot = await realpath(rootDir);
    const dataDir = await mkdtemp(join(tmpdir(), "git-panel-ui-smoke-"));
    const transport = new StdioClientTransport({
      command: "node",
      args: [join(rootDir, "dist/server.mjs"), "--data-dir", dataDir],
    });
    const client = new Client(
      { name: "ui-smoke-test", version: "1.0.0" },
      {
        capabilities: {
          extensions: {
            "io.modelcontextprotocol/ui": {
              mimeTypes: ["text/html;profile=mcp-app"],
            },
          },
        },
      },
    );

    try {
      await client.connect(transport);
      const uiRes = await client.callTool({
        name: "open_git_panel",
        arguments: { repoPath: rootDir },
      });
      assert.notEqual(uiRes.isError, true);
      const structured = uiRes.structuredContent as { readonly activeRepo?: string; readonly status?: unknown };
      assert.equal(structured.activeRepo, realRoot);
      assert.equal(structured.status, null);
    } finally {
      await client.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
