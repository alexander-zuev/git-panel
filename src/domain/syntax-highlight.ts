import {
  createHighlighterCoreSync,
  type HighlighterCore,
  type ThemeRegistration,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { DiffLine } from "./git-types.ts";
import { BUNDLED_LANGUAGE_GRAMMARS, detectLanguageId } from "./syntax-languages.ts";
import type { InlineSegment } from "./word-diff.ts";

export type SyntaxSpan = {
  readonly text: string;
  readonly color: string | null;
  readonly italic: boolean;
  readonly bold: boolean;
};

export type ComposedSegment = {
  readonly text: string;
  readonly changed: boolean;
  readonly color: string | null;
  readonly italic: boolean;
  readonly bold: boolean;
};

const MAX_HIGHLIGHT_LINE_CHARS = 500;
const THEME_NAME = "git-panel-zed";
const FONT_STYLE_ITALIC = 1;
const FONT_STYLE_BOLD = 2;

const ZED_CSS_THEME: ThemeRegistration = {
  name: THEME_NAME,
  type: "dark",
  fg: "var(--text-primary)",
  bg: "transparent",
  settings: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "var(--syn-comment)", fontStyle: "italic" },
    },
    {
      scope: [
        "string",
        "string.quoted",
        "string.template",
        "punctuation.definition.string",
        "markup.inline.raw",
      ],
      settings: { foreground: "var(--syn-string)" },
    },
    {
      scope: [
        "constant.numeric",
        "constant.language",
        "constant.character",
        "constant.other",
        "support.constant",
      ],
      settings: { foreground: "var(--syn-number)" },
    },
    {
      scope: [
        "keyword",
        "keyword.control",
        "storage.type",
        "storage.modifier",
        "punctuation.definition.template-expression",
      ],
      settings: { foreground: "var(--syn-keyword)" },
    },
    {
      scope: [
        "entity.name.function",
        "support.function",
        "meta.function-call entity.name.function",
        "variable.function",
      ],
      settings: { foreground: "var(--syn-function)" },
    },
    {
      scope: [
        "entity.name.type",
        "entity.name.class",
        "entity.name.struct",
        "entity.name.interface",
        "entity.name.enum",
        "entity.other.inherited-class",
        "support.type",
        "support.class",
        "support.class.component",
        "meta.type.annotation entity.name.type",
      ],
      settings: { foreground: "var(--syn-type)" },
    },
    {
      scope: ["entity.name.tag", "support.type.property-name.json", "support.type.property-name.css"],
      settings: { foreground: "var(--syn-tag)" },
    },
    {
      scope: [
        "variable.other.property",
        "variable.other.object.property",
        "entity.other.attribute-name",
        "meta.object-literal.key",
        "support.type.property-name",
        "entity.name.tag.yaml",
      ],
      settings: { foreground: "var(--syn-property)" },
    },
    {
      scope: ["keyword.operator", "storage.type.function.arrow"],
      settings: { foreground: "var(--syn-operator)" },
    },
    {
      scope: ["punctuation", "meta.brace", "punctuation.separator", "punctuation.terminator"],
      settings: { foreground: "var(--syn-punctuation)" },
    },
    {
      scope: ["markup.heading", "entity.name.section.markdown"],
      settings: { foreground: "var(--syn-function)", fontStyle: "bold" },
    },
    {
      scope: ["markup.bold"],
      settings: { fontStyle: "bold" },
    },
    {
      scope: ["markup.italic"],
      settings: { fontStyle: "italic" },
    },
  ],
};

let cachedHighlighter: HighlighterCore | null = null;

function getHighlighter(): HighlighterCore {
  if (!cachedHighlighter) {
    cachedHighlighter = createHighlighterCoreSync({
      themes: [ZED_CSS_THEME],
      langs: [...BUNDLED_LANGUAGE_GRAMMARS],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
  }
  return cachedHighlighter;
}

function toSyntaxSpans(
  tokens: ReadonlyArray<{ readonly content: string; readonly color?: string; readonly fontStyle?: number }>,
): ReadonlyArray<SyntaxSpan> {
  const spans: SyntaxSpan[] = [];
  for (const tok of tokens) {
    if (tok.content.length === 0) {
      continue;
    }
    const color =
      tok.color && tok.color !== "var(--text-primary)" ? tok.color : null;
    const style = tok.fontStyle ?? 0;
    const italic = (style & FONT_STYLE_ITALIC) !== 0;
    const bold = (style & FONT_STYLE_BOLD) !== 0;
    const prev = spans[spans.length - 1];
    if (prev && prev.color === color && prev.italic === italic && prev.bold === bold) {
      spans[spans.length - 1] = {
        text: prev.text + tok.content,
        color,
        italic,
        bold,
      };
    } else {
      spans.push({ text: tok.content, color, italic, bold });
    }
  }
  return spans;
}

/**
 * Tokenizes a hunk's old side (`context` + `del`) and new side (`context` + `add`)
 * independently so multi-line strings, comments, and JSX stay synchronized across edits.
 */
export function highlightHunkSides(
  lines: ReadonlyArray<DiffLine>,
  filePath: string,
): ReadonlyMap<number, ReadonlyArray<SyntaxSpan>> {
  const result = new Map<number, ReadonlyArray<SyntaxSpan>>();
  const lang = detectLanguageId(filePath);
  if (!lang || lines.length === 0) {
    return result;
  }

  const oldIndices: number[] = [];
  const oldTexts: string[] = [];
  const newIndices: number[] = [];
  const newTexts: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.kind === "meta") {
      continue;
    }
    const safeText = line.text.length > MAX_HIGHLIGHT_LINE_CHARS ? "" : line.text;
    if (line.kind === "context" || line.kind === "del") {
      oldIndices.push(i);
      oldTexts.push(safeText);
    }
    if (line.kind === "context" || line.kind === "add") {
      newIndices.push(i);
      newTexts.push(safeText);
    }
  }

  let highlighter: HighlighterCore;
  try {
    highlighter = getHighlighter();
  } catch {
    return result;
  }

  if (oldTexts.length > 0) {
    try {
      const { tokens } = highlighter.codeToTokens(oldTexts.join("\n"), {
        lang,
        theme: THEME_NAME,
      });
      for (let k = 0; k < oldIndices.length; k += 1) {
        const lineIdx = oldIndices[k];
        const line = lineIdx !== undefined ? lines[lineIdx] : undefined;
        const lineTokens = tokens[k];
        if (
          lineIdx !== undefined &&
          line &&
          line.kind === "del" &&
          line.text.length <= MAX_HIGHLIGHT_LINE_CHARS &&
          lineTokens
        ) {
          result.set(lineIdx, toSyntaxSpans(lineTokens));
        }
      }
    } catch {
      // Fallback gracefully to plain text on malformed grammar input.
    }
  }

  if (newTexts.length > 0) {
    try {
      const { tokens } = highlighter.codeToTokens(newTexts.join("\n"), {
        lang,
        theme: THEME_NAME,
      });
      for (let k = 0; k < newIndices.length; k += 1) {
        const lineIdx = newIndices[k];
        const line = lineIdx !== undefined ? lines[lineIdx] : undefined;
        const lineTokens = tokens[k];
        if (
          lineIdx !== undefined &&
          line &&
          (line.kind === "add" || line.kind === "context") &&
          line.text.length <= MAX_HIGHLIGHT_LINE_CHARS &&
          lineTokens
        ) {
          result.set(lineIdx, toSyntaxSpans(lineTokens));
        }
      }
    } catch {
      // Fallback gracefully to plain text on malformed grammar input.
    }
  }

  return result;
}

/**
 * Composes syntax token spans with intra-line word-diff segments in a single O(n) pass
 * so changed words keep full syntax color inside `.word-add` / `.word-del` pills.
 */
export function mergeSyntaxWithWordDiff(
  syntaxSpans: ReadonlyArray<SyntaxSpan> | null,
  wordSegments: ReadonlyArray<InlineSegment> | null,
  fallbackText: string,
): ReadonlyArray<ComposedSegment> {
  if (!syntaxSpans || syntaxSpans.length === 0) {
    if (!wordSegments || wordSegments.length === 0) {
      return fallbackText.length > 0
        ? [{ text: fallbackText, changed: false, color: null, italic: false, bold: false }]
        : [];
    }
    return wordSegments.map((seg) => ({
      text: seg.text,
      changed: seg.changed,
      color: null,
      italic: false,
      bold: false,
    }));
  }

  if (!wordSegments || wordSegments.length === 0) {
    return syntaxSpans.map((sp) => ({
      text: sp.text,
      changed: false,
      color: sp.color,
      italic: sp.italic,
      bold: sp.bold,
    }));
  }

  const out: ComposedSegment[] = [];
  let si = 0;
  let sOff = 0;
  let wi = 0;
  let wOff = 0;

  while (si < syntaxSpans.length && wi < wordSegments.length) {
    const sp = syntaxSpans[si];
    const ws = wordSegments[wi];
    if (!sp || !ws) {
      break;
    }
    const sRem = sp.text.length - sOff;
    const wRem = ws.text.length - wOff;
    const take = sRem < wRem ? sRem : wRem;
    if (take > 0) {
      const piece = sp.text.slice(sOff, sOff + take);
      out.push({
        text: piece,
        changed: ws.changed,
        color: sp.color,
        italic: sp.italic,
        bold: sp.bold,
      });
    }
    sOff += take;
    wOff += take;
    if (sOff >= sp.text.length) {
      si += 1;
      sOff = 0;
    }
    if (wOff >= ws.text.length) {
      wi += 1;
      wOff = 0;
    }
  }

  return out;
}
