import { SearchRankingService } from "./search-ranking.service.js";
import type { SearchServiceResult } from "./search.types.js";
import type { SearchStrategyName } from "../knowledge-base/search/index.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeCandidate(
  chunkId: string,
  documentId: string,
  score: number,
  matchedBy: SearchStrategyName[] = ["fts"],
): SearchServiceResult {
  return {
    chunkId,
    documentId,
    versionId: `ver-${documentId}`,
    chunkIndex: 0,
    content: `Content for ${chunkId}`,
    tokenCount: 8,
    score,
    baseScore: score,
    originalRank: 1,
    finalRank: 1,
    matchedBy,
    matchedQueries: ["refund policy"],
    source: {
      documentTitle: `Doc ${documentId}`,
      sourceType: "markdown",
      sourceUrl: null,
    },
  };
}

function testConsensusBoostPromotesMultiRetrieverMatch(): void {
  console.log("\nTest: Consensus bonus promotes multi-retriever candidate");

  const service = new SearchRankingService();
  const candidates = [
    makeCandidate("single-hit", "doc-1", 0.80, ["fts"]),
    makeCandidate("multi-hit", "doc-2", 0.78, ["semantic", "fts", "fuzzy"]),
    makeCandidate("low-hit", "doc-3", 0.20, ["fuzzy"]),
  ];

  const response = service.rank("refund policy", candidates, {
    topK: 3,
    consensusWeight: 0.2,
  });

  assert(
    response.results[0]?.chunkId === "multi-hit",
    "Expected multi-retriever consensus match to rank #1.",
  );
  assert(
    response.results[0]!.retrievalRank === 2 &&
      response.results[0]!.finalRank === 1 &&
      response.results[0]!.rankDelta === 1,
    "Expected rankDelta=+1 for promoted candidate.",
  );
  assert(
    response.results[0]!.breakdown.consensusBonus > 0,
    "Expected positive consensusBonus.",
  );

  console.log("PASS: Consensus bonus promotes multi-retriever candidate");
}

function testDeduplicationKeepsHighestScore(): void {
  console.log("\nTest: Deduplication keeps highest-scoring duplicate chunkId");

  const service = new SearchRankingService();
  const candidates = [
    makeCandidate("dup-chunk", "doc-1", 0.4, ["fuzzy"]),
    makeCandidate("other-chunk", "doc-2", 0.6, ["fts"]),
    makeCandidate("dup-chunk", "doc-1", 0.9, ["semantic", "fts"]),
  ];

  const response = service.rank("refund policy", candidates, { topK: 5 });

  assert(response.duplicatesRemoved === 1, "Expected 1 duplicate removed.");
  assert(response.totalResults === 2, "Expected 2 unique results.");
  assert(
    response.results[0]?.chunkId === "dup-chunk",
    "Expected highest-scoring duplicate to rank #1.",
  );

  console.log("PASS: Deduplication keeps highest-scoring duplicate chunkId");
}

function testDiversityCapAndBackfill(): void {
  console.log("\nTest: Per-document diversity cap and backfill");

  const service = new SearchRankingService();
  const candidates = [
    makeCandidate("d1-c1", "doc-1", 0.95),
    makeCandidate("d1-c2", "doc-1", 0.90),
    makeCandidate("d1-c3", "doc-1", 0.85),
    makeCandidate("d2-c1", "doc-2", 0.50),
  ];

  const capped = service.rank("refund policy", candidates, {
    topK: 3,
    maxChunksPerDocument: 2,
  });

  assert(capped.deferredByDiversity === 1, "Expected 1 chunk deferred by diversity cap.");
  assert(
    capped.results.some((r) => r.chunkId === "d2-c1"),
    "Expected doc-2 chunk to be promoted into top-3 for diversity.",
  );

  // When fewer docs exist, backfill still satisfies topK=4.
  const backfilled = service.rank("refund policy", candidates, {
    topK: 4,
    maxChunksPerDocument: 2,
  });
  assert(
    backfilled.totalResults === 4,
    "Expected diversity backfill to fill remaining slot up to topK=4.",
  );

  console.log("PASS: Per-document diversity cap and backfill");
}

function testMinScoreAndValidation(): void {
  console.log("\nTest: minScore filtering and option validation");

  const service = new SearchRankingService();
  const candidates = [
    makeCandidate("high", "doc-1", 0.9, ["semantic", "fts"]),
    makeCandidate("low", "doc-2", 0.1, ["fuzzy"]),
  ];

  const filtered = service.rank("refund policy", candidates, {
    minScore: 0.5,
  });
  assert(filtered.filteredByMinScore === 1, "Expected 1 chunk filtered by minScore.");
  assert(filtered.totalResults === 1, "Expected only high chunk remaining.");

  let threw = false;
  try {
    service.rank("refund", candidates, { consensusWeight: 0.8 });
  } catch {
    threw = true;
  }
  assert(threw, "Expected error when consensusWeight > 0.5.");

  let threwBlank = false;
  try {
    service.rank("   ", candidates);
  } catch {
    threwBlank = true;
  }
  assert(threwBlank, "Expected error for blank query.");

  console.log("PASS: minScore filtering and option validation");
}

function runRankingTests(): void {
  console.log("\n=== Phase 5.5 Ranking Unit Tests ===");
  testConsensusBoostPromotesMultiRetrieverMatch();
  testDeduplicationKeepsHighestScore();
  testDiversityCapAndBackfill();
  testMinScoreAndValidation();
  console.log("\nALL PHASE 5.5 RANKING TESTS PASSED");
}

runRankingTests();
