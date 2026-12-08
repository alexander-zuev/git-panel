import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LOADING_ENTRIES,
  ROSETTE_EMBLEM_SVG,
  pickRandomLoadingEntry,
} from "../src/ui/loading-screen.ts";

describe("loading screen entries and selection", () => {
  it("contains 12 distinct quotes and status lines with the rosette emblem", () => {
    assert.equal(LOADING_ENTRIES.length, 12);
    const texts = new Set(LOADING_ENTRIES.map((entry) => entry.text));
    assert.equal(texts.size, 12);

    const quotes = LOADING_ENTRIES.filter((entry) => entry.kind === "quote");
    const statuses = LOADING_ENTRIES.filter((entry) => entry.kind === "status");
    assert.equal(quotes.length, 8);
    assert.equal(statuses.length, 4);

    for (const q of quotes) {
      assert.ok(q.attribution.trim().length > 0);
    }
    assert.ok(ROSETTE_EMBLEM_SVG.includes("<svg"));
    assert.ok(ROSETTE_EMBLEM_SVG.includes("rotate(300)"));
  });

  it("avoids repeating the previous entry when picking a random entry", () => {
    const first = LOADING_ENTRIES[0];
    assert.ok(first);
    for (let i = 0; i < 40; i += 1) {
      const next = pickRandomLoadingEntry(first);
      assert.notEqual(next.text, first.text);
    }
  });
});
