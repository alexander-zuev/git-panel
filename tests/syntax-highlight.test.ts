import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  highlightHunkSides,
  mergeSyntaxWithWordDiff,
} from "../src/domain/syntax-highlight.ts";
import { detectLanguageId } from "../src/domain/syntax-languages.ts";
import { computeInlineWordDiff } from "../src/domain/word-diff.ts";

describe("detectLanguageId", () => {
  it("maps extensions and special basenames cleanly and returns null for unknown files", () => {
    assert.equal(detectLanguageId("apps/web/src/price-summary.tsx"), "tsx");
    assert.equal(detectLanguageId("packages/core/rate-engine.ts"), "typescript");
    assert.equal(detectLanguageId("tsconfig.json"), "jsonc");
    assert.equal(detectLanguageId("deploy/Dockerfile.prod"), "dockerfile");
    assert.equal(detectLanguageId("scripts/setup.sh"), "bash");
    assert.equal(detectLanguageId("README.md"), "markdown");
    assert.equal(detectLanguageId("assets/logo.unknownext"), null);
  });
});

describe("highlightHunkSides and mergeSyntaxWithWordDiff", () => {
  it("tokenizes old and new sides independently and preserves multi-line string state", () => {
    const lines = [
      { kind: "context" as const, oldLine: 1, newLine: 1, text: "export function greet(name: string) {" },
      { kind: "del" as const, oldLine: 2, newLine: null, text: '  const msg = "old";' },
      { kind: "add" as const, oldLine: null, newLine: 2, text: "  const msg = `hello" },
      { kind: "add" as const, oldLine: null, newLine: 3, text: "    world`;" },
      { kind: "context" as const, oldLine: 3, newLine: 4, text: "  return msg;" },
    ];

    const highlighted = highlightHunkSides(lines, "src/greet.ts");
    assert.equal(highlighted.size, 5);

    const ctxSpans = highlighted.get(0);
    assert.ok(ctxSpans && ctxSpans.some((s) => s.color === "var(--syn-keyword)" && s.text.includes("export")));
    assert.ok(ctxSpans && ctxSpans.some((s) => s.color === "var(--syn-function)" && s.text.includes("greet")));

    const delSpans = highlighted.get(1);
    assert.ok(delSpans && delSpans.some((s) => s.color === "var(--syn-string)" && s.text.includes("old")));

    // Line 3 is the continuation of the template string opened on line 2.
    const contSpans = highlighted.get(3);
    assert.ok(contSpans && contSpans.some((s) => s.color === "var(--syn-string)" && s.text.includes("world")));
  });

  it("skips highlighting minified lines above 500 chars without throwing", () => {
    const huge = `const x = "${"a".repeat(600)}";`;
    const highlighted = highlightHunkSides(
      [{ kind: "add", oldLine: null, newLine: 1, text: huge }],
      "dist/bundle.js",
    );
    assert.equal(highlighted.has(0), false);
  });

  it("composes syntax token colors cleanly across word-diff changed boundaries", () => {
    const oldText = "  rate: CustomerRate,";
    const newText = "  rate: UsageTierRate,";
    const highlighted = highlightHunkSides(
      [
        { kind: "context", oldLine: 1, newLine: 1, text: "export function calculate(" },
        { kind: "del", oldLine: 2, newLine: null, text: oldText },
        { kind: "add", oldLine: null, newLine: 2, text: newText },
        { kind: "context", oldLine: 3, newLine: 3, text: "): number { return 0; }" },
      ],
      "src/rate.ts",
    );
    const pair = computeInlineWordDiff(oldText, newText);
    const composed = mergeSyntaxWithWordDiff(highlighted.get(2) ?? null, pair.addSegments, newText);

    assert.equal(composed.map((s) => s.text).join(""), newText);
    const changed = composed.find((s) => s.changed && s.text === "UsageTierRate");
    assert.ok(changed, "changed identifier must remain marked changed");
    assert.equal(changed.color, "var(--syn-type)", "changed identifier must keep its syntax color");
  });
});
