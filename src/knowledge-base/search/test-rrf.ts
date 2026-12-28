import {
  DEFAULT_RRF_K,
  reciprocalRankFusion,
} from "./rrf.js";

import type { SearchCandidate } from "./search-common.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeCandidate(
  chunkId: string,
  score: number,
  content = `Content for ${chunkId}`,
): SearchCandidate {
  return {
    chunkId,
    documentId: `doc-${chunkId}`,
    versionId: `ver-${chunkId}`,
    chunkIndex: 0,
    content,
    tokenCount: 10,
    score,
    source: {
      documentTitle: `Title ${chunkId}`,
      sourceType: "markdown",
      sourceUrl: null,
    },
  };
}

function testBasicFusionBoostsOverlap(): void {
  console.log("\nTest: RRF boosts items appearing in multiple lists");

  const results = reciprocalRankFusion(
    [
      {
        sourceName: "semantic",
        items: [makeCandidate("a", 0.9), makeCandidate("b", 0.8), makeCandidate("c", 0.7)],
      },
      {
        sourceName: "fts",
        items: [makeCandidate("b", 0.6), makeCandidate("d", 0.5), makeCandidate("a", 0.4)],
      },
    ],
    { k: DEFAULT_RRF_K },
  );

  // "b" has ranks (2, 1) and "a" has ranks (1, 3), so "b" must rank first.
  assert(results.length === 4, "Expected 4 unique fused results.");
  assert(results[0]?.chunkId === "b", 'Expected "b" to rank first.');
  assert(results[1]?.chunkId === "a", 'Expected "a" to rank second.');
  assert(
    results[0]!.matchedSources.length === 2,
    "Expected top result to record both matched sources.",
  );
  assert(
    results[0]!.contributions.length === 2,
    "Expected 2 contribution records for top result.",
  );

  const expectedBScore = 1 / (60 + 2) + 1 / (60 + 1);
  assert(
    Math.abs(results[0]!.rrfScore - expectedBScore) < 1e-12,
    "Expected exact RRF score formula match.",
  );

  console.log("PASS: RRF boosts items appearing in multiple lists");
}

function testWeightedFusion(): void {
  console.log("\nTest: RRF respects per-list weights");

  const results = reciprocalRankFusion(
    [
      {
        sourceName: "semantic",
        weight: 2.0,
        items: [makeCandidate("sem-1", 0.95)],
      },
      {
        sourceName: "fuzzy",
        weight: 0.5,
        items: [makeCandidate("fuzz-1", 0.99)],
      },
    ],
    { k: 60 },
  );

  assert(results[0]?.chunkId === "sem-1", "Higher-weighted list should win tie rank.");
  assert(
    results[0]!.rrfScore > results[1]!.rrfScore,
    "Expected semantic contribution to exceed fuzzy contribution.",
  );

  console.log("PASS: RRF respects per-list weights");
}

function testDuplicateWithinSameListKeepsBestRank(): void {
  console.log("\nTest: RRF deduplicates repeated chunkId within a single list");

  const results = reciprocalRankFusion([
    {
      sourceName: "fts",
      items: [
        makeCandidate("a", 0.9),
        makeCandidate("b", 0.8),
        makeCandidate("a", 0.3),
      ],
    },
  ]);

  const itemA = results.find((r) => r.chunkId === "a");
  assert(itemA !== undefined, 'Expected "a" in results.');
  assert(
    itemA.contributions.length === 1,
    "Duplicate entry in same list should only be counted once.",
  );
  assert(
    itemA.contributions[0]?.rank === 1,
    "Expected best (first) rank to be retained.",
  );

  console.log("PASS: RRF deduplicates repeated chunkId within a single list");
}

function testEmptyListsAndTopK(): void {
  console.log("\nTest: RRF handles empty lists, zero weights, and topK");

  assert(
    reciprocalRankFusion([]).length === 0,
    "Expected empty output for empty ranked lists.",
  );

  const results = reciprocalRankFusion(
    [
      { sourceName: "empty", items: [] },
      { sourceName: "ignored", weight: 0, items: [makeCandidate("x", 1)] },
      {
        sourceName: "fts",
        items: [makeCandidate("a", 0.9), makeCandidate("b", 0.8), makeCandidate("c", 0.7)],
      },
    ],
    { topK: 2 },
  );

  assert(results.length === 2, "Expected topK to truncate results to 2.");
  assert(
    !results.some((r) => r.chunkId === "x"),
    "Zero-weight list should not contribute.",
  );

  console.log("PASS: RRF handles empty lists, zero weights, and topK");
}

function testValidationErrors(): void {
  console.log("\nTest: RRF validation errors");

  let threwK = false;
  try {
    reciprocalRankFusion([], { k: 0 });
  } catch {
    threwK = true;
  }
  assert(threwK, "Expected error when k <= 0.");

  let threwTopK = false;
  try {
    reciprocalRankFusion([], { topK: 0 });
  } catch {
    threwTopK = true;
  }
  assert(threwTopK, "Expected error when topK < 1.");

  let threwWeight = false;
  try {
    reciprocalRankFusion([
      { sourceName: "fts", weight: -1, items: [makeCandidate("a", 1)] },
    ]);
  } catch {
    threwWeight = true;
  }
  assert(threwWeight, "Expected error when weight < 0.");

  let threwEmptySource = false;
  try {
    reciprocalRankFusion([{ sourceName: "  ", items: [] }]);
  } catch {
    threwEmptySource = true;
  }
  assert(threwEmptySource, "Expected error when sourceName is blank.");

  console.log("PASS: RRF validation errors");
}

function runRrfTests(): void {
  console.log("\n=== RRF Fusion Unit Tests ===");
  testBasicFusionBoostsOverlap();
  testWeightedFusion();
  testDuplicateWithinSameListKeepsBestRank();
  testEmptyListsAndTopK();
  testValidationErrors();
  console.log("\nALL RRF TESTS PASSED");
}

runRrfTests();
