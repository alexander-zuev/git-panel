import assert from "node:assert/strict";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseWorktreeListPorcelain } from "../src/domain/parse-worktree.ts";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

const ALLOWED_MANIFEST_KEYS = new Set([
  "$schema",
  "name",
  "displayName",
  "display_name",
  "description",
  "version",
  "disabled",
  "logo",
  "suggestedPrompts",
  "suggested_prompts",
  "skills",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);

const RESTRICTED_BRAND_PREFIXES = ["antigravity", "gemini", "claude", "cursor"] as const;

type PluginManifest = {
  readonly $schema?: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly version?: string;
  readonly description?: string;
  readonly logo?: string;
  readonly suggestedPrompts?: ReadonlyArray<string>;
  readonly author?: { readonly name?: string; readonly email?: string; readonly url?: string } | string;
  readonly homepage?: string;
  readonly repository?: string;
  readonly license?: string;
  readonly keywords?: ReadonlyArray<string>;
};

async function readJson<T>(relPath: string): Promise<T> {
  const raw = await readFile(join(rootDir, relPath), "utf8");
  return JSON.parse(raw) as T;
}

describe("Antigravity Marketplace plugin compliance", () => {
  it("conforms plugin.json strictly to https://antigravity.google/schemas/v1/plugin.json and Marketplace rules", async () => {
    const manifest = await readJson<PluginManifest & Record<string, unknown>>("plugin.json");

    for (const key of Object.keys(manifest)) {
      assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `Unknown top-level plugin.json key: ${key}`);
    }

    assert.equal(manifest.$schema, "https://antigravity.google/schemas/v1/plugin.json");
    assert.ok(manifest.name && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.name), "name must be kebab-case");
    assert.ok(manifest.displayName && manifest.displayName.length > 0, "displayName is required");
    assert.ok(!/\b(plugin|mcp)\s*$/i.test(manifest.displayName), "displayName must omit Plugin/MCP suffix");

    for (const prefix of RESTRICTED_BRAND_PREFIXES) {
      assert.ok(!manifest.name.toLowerCase().startsWith(prefix), `name must not start with ${prefix}`);
      assert.ok(!manifest.displayName.toLowerCase().startsWith(prefix), `displayName must not start with ${prefix}`);
    }

    assert.ok(manifest.version && /^\d+\.\d+\.\d+$/.test(manifest.version), "version must be SemVer");
    assert.ok(manifest.description, "description is required");
    assert.ok(
      manifest.description.length >= 120 && manifest.description.length <= 160,
      `description length (${manifest.description.length}) must be within 120–160 chars`,
    );

    assert.ok(manifest.logo && !manifest.logo.startsWith("/") && !/^[a-z]+:/i.test(manifest.logo));
    assert.ok(!manifest.logo.split("/").includes(".."), "logo path must not traverse parent dirs");
    assert.ok(/\.(svg|png|jpe?g|webp)$/i.test(manifest.logo));

    assert.ok(Array.isArray(manifest.suggestedPrompts));
    assert.ok(manifest.suggestedPrompts.length >= 1 && manifest.suggestedPrompts.length <= 3);
    for (const prompt of manifest.suggestedPrompts) {
      assert.ok(typeof prompt === "string" && /\S/.test(prompt));
    }

    assert.ok(typeof manifest.author === "object" && manifest.author !== null);
    const allowedAuthorKeys = new Set(["name", "email", "url"]);
    for (const key of Object.keys(manifest.author)) {
      assert.ok(allowedAuthorKeys.has(key), `Unknown author key: ${key}`);
    }
    assert.ok(typeof manifest.author.name === "string" && manifest.author.name.length > 0);
    assert.ok(manifest.author.url?.startsWith("https://"));
    assert.ok(manifest.homepage?.startsWith("https://"));
    assert.ok(manifest.repository?.startsWith("https://"));
    assert.equal(manifest.license, "MIT");
    assert.ok(Array.isArray(manifest.keywords) && manifest.keywords.length > 0);
    for (const kw of manifest.keywords) {
      assert.equal(kw, kw.toLowerCase(), `keyword must be lowercase: ${kw}`);
    }
  });

  it("keeps plugin version synchronized across plugin.json, package.json, server, and UI", async () => {
    const manifest = await readJson<{ readonly version: string }>("plugin.json");
    const pkg = await readJson<{ readonly version: string }>("package.json");
    const serverSrc = await readFile(join(rootDir, "src/server/mcp-server.ts"), "utf8");
    const uiSrc = await readFile(join(rootDir, "src/ui/main.ts"), "utf8");

    assert.equal(pkg.version, manifest.version);
    assert.ok(serverSrc.includes(`const PLUGIN_VERSION = "${manifest.version}";`));
    assert.ok(uiSrc.includes(`new App({ name: "Git Panel", version: "${manifest.version}" }`));
  });

  it("ships a square >=128x128 bundled SVG logo", async () => {
    const manifest = await readJson<{ readonly logo: string }>("plugin.json");
    const svg = await readFile(join(rootDir, manifest.logo), "utf8");
    const rootTag = /<svg\b[^>]*>/.exec(svg)?.[0] ?? "";
    const viewBox = /\bviewBox="0 0 (\d+) (\d+)"/.exec(rootTag);
    const width = /\bwidth="(\d+)"/.exec(rootTag);
    const height = /\bheight="(\d+)"/.exec(rootTag);

    assert.ok(viewBox, "<svg> root tag must define square viewBox");
    assert.equal(viewBox[1], viewBox[2], "SVG logo viewBox must be 1:1 square");
    assert.ok(width && height, "<svg> root tag must define explicit width and height");
    assert.equal(width[1], height[1], "SVG logo width and height must be 1:1 square");
    assert.ok(Number(width[1]) >= 128, "SVG logo must be >=128x128");
  });

  it("validates mcp_config.json path variables, Node entrypoint, and prebuilt target", async () => {
    const cfg = await readJson<{
      readonly variables?: unknown;
      readonly mcpServers: Record<
        string,
        {
          readonly command?: string;
          readonly args?: ReadonlyArray<string>;
          readonly env?: Record<string, string>;
        }
      >;
    }>("mcp_config.json");

    assert.equal(cfg.variables, undefined, "variables must never be declared at root of mcp_config.json");
    const gitServer = cfg.mcpServers["git"];
    assert.ok(gitServer, "mcpServers.git must be configured");
    assert.equal(gitServer.command, "node", "stdio server must use node for cross-platform fallback");
    assert.ok(gitServer.args?.some((a) => a.includes("${PLUGIN_ROOT}/dist/server.mjs")));
    assert.ok(gitServer.args?.some((a) => a.includes("${PLUGIN_DATA}")));
    assert.equal(gitServer.env?.["PLUGIN_ROOT"], undefined, "PLUGIN_ROOT must not be duplicated in env");
    assert.equal(gitServer.env?.["PLUGIN_DATA"], undefined, "PLUGIN_DATA must not be duplicated in env");

    await access(join(rootDir, "dist/server.mjs"));
  });

  it("validates skill frontmatter, folder-name match, and size limits", async () => {
    const skillDirs = await readdir(join(rootDir, "skills"), { withFileTypes: true });
    const dirs = skillDirs.filter((d) => d.isDirectory()).map((d) => d.name);
    assert.ok(dirs.length > 0);

    for (const dir of dirs) {
      const content = await readFile(join(rootDir, "skills", dir, "SKILL.md"), "utf8");
      const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
      assert.ok(fm, `skills/${dir}/SKILL.md must begin with YAML frontmatter`);
      const frontmatter = fm[1] ?? "";
      const body = fm[2] ?? "";

      const nameMatch = /^name:\s*([a-z0-9-]+)\s*$/m.exec(frontmatter);
      assert.equal(nameMatch?.[1], dir, "SKILL.md frontmatter name must match parent directory");
      assert.ok((nameMatch?.[1]?.length ?? 0) <= 64);

      const descMatch = /^description:\s*(?:>-\s*\r?\n((?:[ \t]+.+\r?\n?)+)|(.+))$/m.exec(frontmatter);
      const descText = (descMatch?.[1] ?? descMatch?.[2] ?? "").replace(/\s+/g, " ").trim();
      assert.ok(
        descText.length >= 1 && descText.length <= 1024,
        `SKILL.md description length (${descText.length}) must be 1–1,024 chars`,
      );
      assert.ok(Buffer.byteLength(body, "utf8") < 24_000, "SKILL.md body must stay under 24KB");
      assert.ok(body.split(/\r?\n/).length < 500, "SKILL.md body must stay under 500 lines");
    }
  });

  it("ships a CSP-safe <10 MiB MCP App HTML bundle, valid README asset links, and no shadowed files", async () => {
    const htmlPath = join(rootDir, "dist/app.html");
    const htmlStat = await stat(htmlPath);
    assert.ok(htmlStat.size > 5_000 && htmlStat.size < 10 * 1024 * 1024);

    const html = await readFile(htmlPath, "utf8");
    assert.ok(!/<script[^>]+src="https?:/i.test(html), "app.html must not reference external scripts");
    assert.ok(!/<link[^>]+href="https?:/i.test(html), "app.html must not reference external stylesheets");

    const readme = await readFile(join(rootDir, "README.md"), "utf8");
    for (const match of readme.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g)) {
      const assetRel = match[1];
      assert.ok(assetRel);
      await access(join(rootDir, assetRel));
    }

    for (const forbidden of [".mcp.json", "mcp.json", "AGENTS.md", "GEMINI.md", "hooks/hooks.json"]) {
      await assert.rejects(() => access(join(rootDir, forbidden)), `Unexpected shadowed file: ${forbidden}`);
    }
  });

  it("parses Windows CRLF git worktree porcelain output cleanly", () => {
    const raw = "worktree C:/Users/dev/repo\r\nHEAD 1234567890abcdef\r\nbranch refs/heads/main\r\n\r\nworktree C:/Users/dev/repo-wt\r\nHEAD abcdef1234567890\r\ndetached\r\n";
    const parsed = parseWorktreeListPorcelain(raw);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]?.path, "C:/Users/dev/repo");
    assert.equal(parsed[0]?.branch, "main");
    assert.equal(parsed[1]?.detached, true);
  });
});
