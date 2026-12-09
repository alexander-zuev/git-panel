import type { LanguageRegistration } from "shiki/core";
import bash from "shiki/langs/bash.mjs";
import c from "shiki/langs/c.mjs";
import cpp from "shiki/langs/cpp.mjs";
import css from "shiki/langs/css.mjs";
import dockerfile from "shiki/langs/dockerfile.mjs";
import go from "shiki/langs/go.mjs";
import html from "shiki/langs/html.mjs";
import javascript from "shiki/langs/javascript.mjs";
import json from "shiki/langs/json.mjs";
import jsonc from "shiki/langs/jsonc.mjs";
import jsx from "shiki/langs/jsx.mjs";
import markdown from "shiki/langs/markdown.mjs";
import python from "shiki/langs/python.mjs";
import rust from "shiki/langs/rust.mjs";
import sql from "shiki/langs/sql.mjs";
import swift from "shiki/langs/swift.mjs";
import toml from "shiki/langs/toml.mjs";
import tsx from "shiki/langs/tsx.mjs";
import typescript from "shiki/langs/typescript.mjs";
import yaml from "shiki/langs/yaml.mjs";

/**
 * Bundled syntax grammars (compiled into dist/app.html at build time).
 *
 * To add any of Shiki's 200+ languages:
 * 1. Import the grammar from `shiki/langs/<lang>.mjs` above and add it to `BUNDLED_LANGUAGE_GRAMMARS`.
 * 2. Map its file extensions / basenames in `EXT_TO_LANG` or `BASENAME_TO_LANG` below, then run `pnpm build`.
 */
export type BundledLanguageId =
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "json"
  | "jsonc"
  | "css"
  | "html"
  | "markdown"
  | "python"
  | "rust"
  | "go"
  | "bash"
  | "yaml"
  | "sql"
  | "toml"
  | "swift"
  | "dockerfile"
  | "c"
  | "cpp";

const RAW_GRAMMARS: ReadonlyArray<LanguageRegistration> = [
  ...typescript,
  ...tsx,
  ...javascript,
  ...jsx,
  ...json,
  ...jsonc,
  ...css,
  ...html,
  ...markdown,
  ...python,
  ...rust,
  ...go,
  ...bash,
  ...yaml,
  ...sql,
  ...toml,
  ...swift,
  ...dockerfile,
  ...c,
  ...cpp,
];

const seenGrammarNames = new Set<string>();
export const BUNDLED_LANGUAGE_GRAMMARS: ReadonlyArray<LanguageRegistration> = RAW_GRAMMARS.filter(
  (grammar) => {
    if (seenGrammarNames.has(grammar.name)) {
      return false;
    }
    seenGrammarNames.add(grammar.name);
    return true;
  },
);

const BASENAME_TO_LANG: Readonly<Record<string, BundledLanguageId>> = {
  dockerfile: "dockerfile",
  ".bashrc": "bash",
  ".bash_profile": "bash",
  ".zshrc": "bash",
  ".zprofile": "bash",
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
};

const EXT_TO_LANG: Readonly<Record<string, BundledLanguageId>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  css: "css",
  html: "html",
  htm: "html",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  py: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  yml: "yaml",
  yaml: "yaml",
  sql: "sql",
  toml: "toml",
  swift: "swift",
  dockerfile: "dockerfile",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
};

/**
 * Resolves a repository-relative file path to one of the bundled Shiki grammar IDs,
 * or `null` when no grammar is registered (falls back cleanly to plain text).
 */
export function detectLanguageId(filePath: string): BundledLanguageId | null {
  const slashIdx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const base = (slashIdx === -1 ? filePath : filePath.slice(slashIdx + 1)).toLowerCase();
  if (!base) {
    return null;
  }

  const exact = BASENAME_TO_LANG[base];
  if (exact) {
    return exact;
  }
  if (base.startsWith("dockerfile.")) {
    return "dockerfile";
  }

  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) {
    return null;
  }
  const ext = base.slice(dotIdx + 1);
  return EXT_TO_LANG[ext] ?? null;
}
