import { SearchEvidenceService } from "./search-evidence.service.js";
import type {
  RankedSearchResult,
  SearchRankingResponse,
} from "./search-ranking.types.js";
import type { QueryClassificationResult } from "./query-classifier.types.js";
import type { SearchRetrievalResponse } from "./search-retrieval.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeRankedResult(
  overrides: Partial<RankedSearchResult> & {
    chunkId: string;
    documentId: string;
  },
): RankedSearchResult {
  const finalRank = overrides.finalRank ?? 1;
  const score = overrides.score ?? 0.8;
  const confidence = overrides.confidence ?? 0.8;

  return {
    versionId: `ver-${overrides.documentId}`,
    chunkIndex: 0,
    content: `Default content for ${overrides.chunkId}.`,
    tokenCount: 10,
    retrievalRank: finalRank,
    finalRank,
    rankDelta: 0,
    score,
    confidence,
    matchedBy: ["semantic", "fts"],
    matchedQueries: ["laptop return policy"],
    breakdown: {
      retrievalScore: score,
      normalizedBaseScore: score,
      consensusBonus: 0,
      finalScore: score,
    },
    source: {
      documentTitle: `Doc ${overrides.documentId}`,
      sourceType: "markdown",
      sourceUrl: `https://example.com/${overrides.documentId}`,
    },
    ...overrides,
  };
}

function makeRankingResponse(
  results: RankedSearchResult[],
  overrides: Partial<SearchRankingResponse> = {},
): SearchRankingResponse {
  return {
    query: "laptop return policy",
    totalInputCandidates: results.length,
    duplicatesRemoved: 0,
    filteredByMinScore: 0,
    deferredByDiversity: 0,
    totalResults: results.length,
    results,
    ...overrides,
  };
}

function testBuildsCitationsAndFormattedContext(): void {
  console.log("\nTest: Builds citation-backed evidence items and formatted context");

  const service = new SearchEvidenceService();
  const ranking = makeRankingResponse(
    [
      makeRankedResult({
        chunkId: "c1",
        documentId: "doc-returns",
        finalRank: 1,
        score: 0.91,
        confidence: 0.88,
        matchedBy: ["semantic", "fts", "fuzzy"],
        content:
          "Customers can return unopened laptops within 7 days of delivery for a full refund.",
        source: {
          documentTitle: "Return Policy",
          sourceType: "markdown",
          sourceUrl: "https://example.com/returns",
        },
      }),
      makeRankedResult({
        chunkId: "c2",
        documentId: "doc-warranty",
        finalRank: 2,
        score: 0.72,
        confidence: 0.65,
        matchedBy: ["semantic"],
        content:
          "Hardware defects are covered under the 1-year limited warranty.",
        source: {
          documentTitle: "Warranty Guide",
          sourceType: "markdown",
          sourceUrl: null,
        },
      }),
    ],
    {
      totalInputCandidates: 6,
      duplicatesRemoved: 1,
      deferredByDiversity: 1,
    },
  );

  const classification: QueryClassificationResult = {
    query: "laptop return policy",
    normalizedQuery: "laptop return policy",
    primaryIntent: "keyword",
    secondaryIntents: [],
    confidence: 0.82,
    reasons: ["Matched domain keywords"],
    signals: {
      tokenCount: 3,
      charLength: 20,
      hasQuotes: false,
      hasQuestionMark: false,
      startsWithQuestionWord: false,
      hasIdentifierPattern: false,
      hasMultipleClauses: false,
      questionCount: 0,
      suspectedTypoTerms: [],
      matchedDomainTerms: ["return", "policy"],
    },
    classifier: "rule-based",
  };

  const retrieval: SearchRetrievalResponse = {
    requestId: "req-123",
    tenantId: "tenant-1",
    query: "laptop return policy",
    plannedProfile: "keyword",
    executedProfile: "hybrid_rrf",
    fallbackProfile: "hybrid_rrf",
    usedPlanFallback: true,
    fallbackTrigger: "empty_results",
    fallbackReason: "Primary returned 0 results",
    candidatePoolSize: 10,
    totalCandidates: 6,
    latencyMs: 24.5,
    strategiesRequested: ["semantic", "fts", "fuzzy"],
    strategiesSucceeded: ["semantic", "fts", "fuzzy"],
    timings: [],
    errors: [],
    candidates: [],
  };

  const output = service.build({
    tenantId: "tenant-1",
    query: "laptop return policy",
    ranking,
    classification,
    retrieval,
    options: {
      agentId: "search-agent",
      agentRunId: "run-99",
    },
  });

  assert(output.schemaVersion === "1.0", "Expected schemaVersion 1.0.");
  assert(output.items.length === 2, "Expected 2 evidence items.");
  assert(output.citations.length === 2, "Expected 2 citations.");
  assert(
    output.items[0]?.citationId === "S1" &&
      output.items[0]?.citationLabel === "[S1] Return Policy",
    "Expected S1 citation label.",
  );
  assert(
    output.items[1]?.citationId === "S2" &&
      output.citations[1]?.sourceUrl === null,
    "Expected S2 citation with null sourceUrl.",
  );
  assert(
    output.formattedContext.includes("[S1]") &&
      output.formattedContext.includes("Document: Return Policy") &&
      output.formattedContext.includes("Source URL: Not available"),
    "Expected formattedContext to include citation headers and content.",
  );
  assert(output.quality.hasEvidence === true, "Expected hasEvidence=true.");
  assert(output.quality.isLowConfidence === false, "Expected isLowConfidence=false.");
  assert(output.quality.uniqueDocumentCount === 2, "Expected 2 unique docs.");
  assert(output.quality.usedFallback === true, "Expected usedFallback=true.");
  assert(
    output.metadata.requestId === "req-123" &&
      output.metadata.executedProfile === "hybrid_rrf" &&
      output.metadata.intent === "keyword" &&
      output.metadata.agentId === "search-agent" &&
      output.metadata.agentRunId === "run-99" &&
      output.metadata.totalCandidatesEvaluated === 6 &&
      output.metadata.duplicatesRemoved === 1 &&
      output.metadata.deferredByDiversity === 1,
    "Expected upstream metadata to propagate cleanly.",
  );

  console.log("PASS: Builds citation-backed evidence items and formatted context");
}

function testEmptyRankingSetsLowConfidence(): void {
  console.log("\nTest: Empty ranking sets hasEvidence=false and isLowConfidence=true");

  const service = new SearchEvidenceService();
  const output = service.build({
    tenantId: "tenant-1",
    query: "unknown topic",
    ranking: makeRankingResponse([]),
  });

  assert(output.items.length === 0, "Expected 0 items.");
  assert(output.citations.length === 0, "Expected 0 citations.");
  assert(output.formattedContext === "", "Expected empty formattedContext.");
  assert(output.quality.hasEvidence === false, "Expected hasEvidence=false.");
  assert(output.quality.isLowConfidence === true, "Expected isLowConfidence=true.");
  assert(output.quality.overallConfidence === 0, "Expected overallConfidence=0.");
  assert(output.quality.topConfidence === 0, "Expected topConfidence=0.");

  console.log("PASS: Empty ranking sets hasEvidence=false and isLowConfidence=true");
}

function testConfidenceFilteringAndReindexing(): void {
  console.log("\nTest: Confidence filtering drops weak chunks and re-indexes citations");

  const service = new SearchEvidenceService();
  const ranking = makeRankingResponse([
    makeRankedResult({
      chunkId: "weak-1",
      documentId: "doc-1",
      finalRank: 1,
      confidence: 0.25,
    }),
    makeRankedResult({
      chunkId: "strong-1",
      documentId: "doc-2",
      finalRank: 2,
      confidence: 0.4,
    }),
  ]);

  const output = service.build({
    tenantId: "tenant-1",
    query: "laptop return",
    ranking,
    options: {
      minConfidence: 0.3,
      lowConfidenceThreshold: 0.5,
    },
  });

  assert(output.quality.filteredByConfidence === 1, "Expected 1 item filtered.");
  assert(output.items.length === 1, "Expected 1 remaining item.");
  assert(
    output.items[0]?.chunkId === "strong-1" &&
      output.items[0]?.citationId === "S1" &&
      output.items[0]?.rank === 1,
    "Expected remaining item to be re-indexed as S1 / rank 1.",
  );
  assert(
    output.quality.isLowConfidence === true,
    "Expected isLowConfidence=true because 0.4 < 0.5 threshold.",
  );

  console.log("PASS: Confidence filtering drops weak chunks and re-indexes citations");
}

function testTruncationByCountAndContextBudget(): void {
  console.log("\nTest: Truncation enforces maxEvidenceItems and maxContextCharacters");

  const service = new SearchEvidenceService();
  const ranking = makeRankingResponse([
    makeRankedResult({
      chunkId: "c1",
      documentId: "doc-1",
      finalRank: 1,
      content: "A".repeat(200),
    }),
    makeRankedResult({
      chunkId: "c2",
      documentId: "doc-2",
      finalRank: 2,
      content: "B".repeat(200),
    }),
    makeRankedResult({
      chunkId: "c3",
      documentId: "doc-3",
      finalRank: 3,
      content: "C".repeat(200),
    }),
  ]);

  const countCapped = service.build({
    tenantId: "tenant-1",
    query: "test",
    ranking,
    options: { maxEvidenceItems: 2 },
  });
  assert(countCapped.items.length === 2, "Expected 2 items after count cap.");
  assert(countCapped.quality.truncated === true, "Expected truncated=true.");

  const budgetCapped = service.build({
    tenantId: "tenant-1",
    query: "test",
    ranking,
    options: { maxContextCharacters: 450 },
  });
  assert(budgetCapped.items.length === 1, "Expected only 1 item to fit budget.");
  assert(budgetCapped.quality.truncated === true, "Expected truncated=true.");
  assert(
    budgetCapped.formattedContext.length <= 450,
    "Expected formattedContext to stay within maxContextCharacters.",
  );

  console.log("PASS: Truncation enforces maxEvidenceItems and maxContextCharacters");
}

function testQueryFocusedExcerpt(): void {
  console.log("\nTest: Query-focused excerpt centers around matched term");

  const service = new SearchEvidenceService();
  const longContent = [
    "Section one contains general background information about shipping schedules and regional warehouses.",
    "Additional introductory text explains how packages move between fulfillment centers every weekday.",
    "Regarding laptop warranty claims, customers must report hardware defects within 48 hours of delivery.",
    "Further notes cover packaging guidelines and carrier tracking updates.",
  ].join(" ");

  const output = service.build({
    tenantId: "tenant-1",
    query: "hardware defects",
    ranking: makeRankingResponse([
      makeRankedResult({
        chunkId: "c1",
        documentId: "doc-1",
        content: longContent,
      }),
    ]),
    options: { maxExcerptCharacters: 110 },
  });

  const excerpt = output.items[0]?.excerpt ?? "";
  assert(excerpt.length <= 110, `Expected excerpt <= 110 chars, got ${excerpt.length}.`);
  assert(
    excerpt.toLowerCase().includes("hardware defects"),
    `Expected excerpt to contain matched query phrase, got: "${excerpt}".`,
  );

  console.log("PASS: Query-focused excerpt centers around matched term");
}

function testValidation(): void {
  console.log("\nTest: Input and option validation");

  const service = new SearchEvidenceService();
  const ranking = makeRankingResponse([]);

  const cases: Array<() => unknown> = [
    () => service.build({ tenantId: "  ", query: "q", ranking }),
    () => service.build({ tenantId: "t1", query: "  ", ranking }),
    () =>
      service.build({
        tenantId: "t1",
        query: "q",
        ranking,
        options: { maxEvidenceItems: 0 },
      }),
    () =>
      service.build({
        tenantId: "t1",
        query: "q",
        ranking,
        options: { maxContextCharacters: -10 },
      }),
    () =>
      service.build({
        tenantId: "t1",
        query: "q",
        ranking,
        options: { maxExcerptCharacters: 0 },
      }),
    () =>
      service.build({
        tenantId: "t1",
        query: "q",
        ranking,
        options: { minConfidence: 1.5 },
      }),
    () =>
      service.build({
        tenantId: "t1",
        query: "q",
        ranking,
        options: { lowConfidenceThreshold: -0.1 },
      }),
  ];

  for (const fn of cases) {
    let threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    assert(threw, "Expected validation error to be thrown.");
  }

  console.log("PASS: Input and option validation");
}

function runEvidenceTests(): void {
  console.log("\n=== Phase 5.6 Evidence Output Unit Tests ===");
  testBuildsCitationsAndFormattedContext();
  testEmptyRankingSetsLowConfidence();
  testConfidenceFilteringAndReindexing();
  testTruncationByCountAndContextBudget();
  testQueryFocusedExcerpt();
  testValidation();
  console.log("\nALL PHASE 5.6 EVIDENCE OUTPUT TESTS PASSED");
}

runEvidenceTests();
