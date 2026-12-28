import {
  LexicalSemanticReranker,
  NoOpReranker,
  RerankerService,
} from "./reranker.service.js";
import type { SearchCandidate } from "./search-common.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeCandidate(
  chunkId: string,
  score: number,
  content: string,
  documentTitle: string,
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
      documentTitle,
      sourceType: "markdown",
      sourceUrl: null,
    },
  };
}

async function testLexicalRerankerPromotesExactAndTitleMatch(): Promise<void> {
  console.log("\nTest: Reranker promotes exact phrase and title match");

  const service = new RerankerService(new LexicalSemanticReranker());
  const candidates: SearchCandidate[] = [
    makeCandidate(
      "weak",
      0.85,
      "General shipping and account information for customers.",
      "FAQ",
    ),
    makeCandidate(
      "strong",
      0.70,
      "Our refund policy allows full returns within 30 days of purchase.",
      "Refund Policy",
    ),
  ];

  const response = await service.rerank("refund policy", candidates);

  assert(response.provider === "local-lexical-reranker", "Expected local reranker.");
  assert(response.totalResults === 2, "Expected 2 reranked results.");
  assert(
    response.results[0]?.chunkId === "strong",
    "Expected exact phrase + title match to be promoted to rank 1.",
  );
  assert(
    response.results[0]!.originalRank === 2 && response.results[0]!.newRank === 1,
    "Expected originalRank/newRank tracking to be accurate.",
  );
  assert(
    response.results[0]!.breakdown.exactPhraseMatch === 1,
    "Expected exactPhraseMatch=1 for strong candidate.",
  );
  assert(
    response.results[0]!.breakdown.titleMatch === 1,
    "Expected titleMatch=1 for strong candidate.",
  );

  console.log("PASS: Reranker promotes exact phrase and title match");
}

async function testTopKAndMinScoreFiltering(): Promise<void> {
  console.log("\nTest: Reranker respects topK and minScore");

  const service = new RerankerService();
  const candidates: SearchCandidate[] = [
    makeCandidate("a", 0.9, "Express shipping delivery takes 2 days.", "Shipping"),
    makeCandidate("b", 0.5, "Standard shipping takes 5 days.", "Delivery"),
    makeCandidate("c", 0.1, "Unrelated invoice statement note.", "Billing"),
  ];

  const topOne = await service.rerank("express shipping", candidates, { topK: 1 });
  assert(topOne.totalResults === 1, "Expected topK=1 truncation.");

  const filtered = await service.rerank("express shipping", candidates, {
    minScore: 0.4,
  });
  assert(
    !filtered.results.some((r) => r.chunkId === "c"),
    "Expected low-scoring candidate to be filtered out by minScore.",
  );

  console.log("PASS: Reranker respects topK and minScore");
}

async function testNoOpRerankerPreservesOrder(): Promise<void> {
  console.log("\nTest: NoOpReranker preserves original ranking");

  const service = new RerankerService(new NoOpReranker());
  const candidates: SearchCandidate[] = [
    makeCandidate("first", 0.3, "First item", "Doc 1"),
    makeCandidate("second", 0.9, "Second item", "Doc 2"),
  ];

  const response = await service.rerank("item", candidates);

  assert(response.results[0]?.chunkId === "first", "Expected original order preserved.");
  assert(response.results[1]?.chunkId === "second", "Expected original order preserved.");

  console.log("PASS: NoOpReranker preserves original ranking");
}

async function testEmptyAndValidation(): Promise<void> {
  console.log("\nTest: Reranker empty candidates and validation");

  const service = new RerankerService();

  const empty = await service.rerank("refund", []);
  assert(empty.totalResults === 0, "Expected 0 results for empty candidates.");

  let threwQuery = false;
  try {
    await service.rerank("   ", []);
  } catch {
    threwQuery = true;
  }
  assert(threwQuery, "Expected error for blank rerank query.");

  let threwTopK = false;
  try {
    await service.rerank("refund", [], { topK: 0 });
  } catch {
    threwTopK = true;
  }
  assert(threwTopK, "Expected error for non-positive topK.");

  console.log("PASS: Reranker empty candidates and validation");
}

async function runRerankerTests(): Promise<void> {
  console.log("\n=== Reranker Unit Tests ===");
  await testLexicalRerankerPromotesExactAndTitleMatch();
  await testTopKAndMinScoreFiltering();
  await testNoOpRerankerPreservesOrder();
  await testEmptyAndValidation();
  console.log("\nALL RERANKER TESTS PASSED");
}

await runRerankerTests();
