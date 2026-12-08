import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(rootDir, "dist");

async function build() {
  await mkdir(distDir, { recursive: true });

  // 1. Bundle MCP server into a standalone ESM script (keeps node builtins external).
  await esbuild.build({
    absWorkingDir: rootDir,
    entryPoints: ["src/server/mcp-server.ts"],
    outfile: "dist/server.mjs",
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    banner: {
      // Allow CJS sub-dependencies inside ESM bundle if any use require().
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });

  // 2. Bundle UI client JS + CSS into one self-contained HTML document (CSP-safe).
  const uiBundle = await esbuild.build({
    absWorkingDir: rootDir,
    entryPoints: ["src/ui/main.ts"],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
  });

  const bundledJs = uiBundle.outputFiles[0]?.text ?? "";
  const css = await readFile(join(rootDir, "src/ui/styles.css"), "utf8");
  const template = await readFile(join(rootDir, "src/ui/index.html"), "utf8");

  // Escape </script> sequences inside bundled JS so HTML parsing never terminates early.
  const safeJs = bundledJs.replace(/<\/script>/gi, "<\\/script>");
  const safeCss = css.replace(/<\/style>/gi, "<\\/style>");

  const singleHtml = template
    .replace("/* __INLINE_CSS__ */", () => safeCss)
    .replace("/* __INLINE_JS__ */", () => safeJs);

  const outHtmlPath = join(distDir, "app.html");
  await writeFile(outHtmlPath, singleHtml, "utf8");

  const sizeKb = (Buffer.byteLength(singleHtml, "utf8") / 1024).toFixed(1);
  console.log(`Built dist/server.mjs and dist/app.html (${sizeKb} KB)`);
}

await build();
