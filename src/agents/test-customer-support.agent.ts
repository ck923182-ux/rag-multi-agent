import type {
  QueryClassificationResult,
  SearchRetrievalResponse,
  SearchServiceResult,
  SelectedSearchPlan,
} from "../search/index.js";

import { CustomerSupportAgent } from "./customer-support.agent.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeCandidate(
  chunkId: string,
  documentId: string,
  score: number,
  content: string,
): SearchServiceResult {
  return {
    chunkId,
    documentId,
    versionId: `ver-${documentId}`,
    chunkIndex: 0,
    content,
    tokenCount: 12,
    score,
    baseScore: score,
    originalRank: 1,
    finalRank: 1,
    matchedBy: ["semantic", "fts", "fuzzy"],
    matchedQueries: ["laptop return policy"],
    source: {
      documentTitle: `Doc ${documentId}`,
      sourceType: "markdown",
      sourceUrl: `https://example.com/${documentId}`,
    },
  };
}

function makeClassification(query: string): QueryClassificationResult {
  return {
    query,
    normalizedQuery: query.toLowerCase(),
    primaryIntent: "semantic_question",
    secondaryIntents: [],
    confidence: 0.9,
    reasons: ["Question about return policy"],
    signals: {
      tokenCount: query.split(/\s+/).length,
      charLength: query.length,
      hasQuotes: false,
      hasQuestionMark: query.includes("?"),
      startsWithQuestionWord: true,
      hasIdentifierPattern: false,
      hasMultipleClauses: false,
      questionCount: query.includes("?") ? 1 : 0,
      suspectedTypoTerms: [],
      matchedDomainTerms: ["return", "policy"],
    },
    classifier: "mock-classifier",
  };
}

function makePlan(): SelectedSearchPlan {
  return {
    profile: "production_default",
    strategies: ["semantic", "fts", "fuzzy"],
    fallbackProfile: "keyword",
    enableQueryExpansion: true,
    enableReranking: true,
    maxExpansions: 2,
    fuzzyThreshold: 0.3,
    basedOnIntent: "semantic_question",
    confidence: 0.9,
    wasOverridden: false,
    reason: "Default hybrid strategy for question query.",
  };
}

function makeRetrievalResponse(
  tenantId: string,
  query: string,
  candidates: SearchServiceResult[],
  overrides: Partial<SearchRetrievalResponse> = {},
): SearchRetrievalResponse {
  return {
    requestId: "req-cs-1",
    tenantId,
    query,
    plannedProfile: "production_default",
    executedProfile: "production_default",
    fallbackProfile: "keyword",
    usedPlanFallback: false,
    fallbackTrigger: "none",
    fallbackReason: null,
    candidatePoolSize: 10,
    totalCandidates: candidates.length,
    latencyMs: 14.2,
    strategiesRequested: ["semantic", "fts", "fuzzy"],
    strategiesSucceeded: ["semantic", "fts", "fuzzy"],
    timings: [],
    errors: [],
    candidates,
    ...overrides,
  };
}

async function testCompletedWithGroundedEvidence(): Promise<void> {
  console.log("\nTest: Completed status with grounded evidence and metadata");

  const agent = new CustomerSupportAgent({
    classifier: {
      async classify(query) {
        return makeClassification(query);
      },
    },
    strategySelector: {
      select() {
        return makePlan();
      },
    },
    retriever: {
      async retrieve(input) {
        assert(
          input.agentId === "agent-1" && input.agentRunId === "run-1",
          "Expected agentId and agentRunId to be forwarded to retriever.",
        );
        return makeRetrievalResponse(input.tenantId, input.query, [
          makeCandidate(
            "c1",
            "returns",
            0.92,
            "Unopened laptops can be returned within 7 days of delivery.",
          ),
          makeCandidate(
            "c2",
            "warranty",
            0.78,
            "Hardware defects are covered for 1 year under limited warranty.",
          ),
        ]);
      },
    },
  });

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "What is the laptop return policy?",
    agentId: "agent-1",
    agentRunId: "run-1",
    topK: 3,
  });

  assert(response.agentType === "customer_support", "Expected customer_support type.");
  assert(response.status === "completed", `Expected completed, got ${response.status}.`);
  assert(response.evidence !== undefined, "Expected evidence on response.");
  assert(response.evidence!.items.length === 2, "Expected 2 evidence items.");
  assert(response.evidence!.metadata.agentId === "agent-1", "Expected agentId in evidence metadata.");
  assert(response.evidence!.metadata.agentRunId === "run-1", "Expected agentRunId in evidence metadata.");
  assert(response.confidence > 0.45, "Expected confidence > 0.45.");
  assert(response.latencyMs >= 0, "Expected non-negative latencyMs.");

  console.log("PASS: Completed status with grounded evidence and metadata");
}

async function testEmptyEvidenceNeedsFallback(): Promise<void> {
  console.log("\nTest: Empty evidence returns needs_fallback");

  const agent = new CustomerSupportAgent({
    classifier: {
      async classify(query) {
        return makeClassification(query);
      },
    },
    strategySelector: {
      select() {
        return makePlan();
      },
    },
    retriever: {
      async retrieve(input) {
        return makeRetrievalResponse(input.tenantId, input.query, []);
      },
    },
  });

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Do you sell spaceships?",
  });

  assert(response.status === "needs_fallback", `Expected needs_fallback, got ${response.status}.`);
  assert(response.evidence?.quality.hasEvidence === false, "Expected hasEvidence=false.");
  assert(response.warnings.length > 0, "Expected warning when no evidence is found.");
  assert(response.confidence === 0, "Expected confidence=0.");

  console.log("PASS: Empty evidence returns needs_fallback");
}

async function testLowConfidenceNeedsFallbackAndWarningOnPlanFallback(): Promise<void> {
  console.log("\nTest: Low confidence returns needs_fallback and logs fallback warning");

  const agent = new CustomerSupportAgent(
    {
      classifier: {
        async classify(query) {
          return makeClassification(query);
        },
      },
      strategySelector: {
        select() {
          return makePlan();
        },
      },
      retriever: {
        async retrieve(input) {
          return makeRetrievalResponse(
            input.tenantId,
            input.query,
            [makeCandidate("c1", "faq", 0.25, "General FAQ information.")],
            {
              executedProfile: "keyword",
              usedPlanFallback: true,
              fallbackTrigger: "primary_error",
            },
          );
        },
      },
    },
    {
      evidenceOptions: {
        lowConfidenceThreshold: 0.99,
      },
    },
  );

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "How do I claim refund?",
  });

  assert(response.status === "needs_fallback", `Expected needs_fallback, got ${response.status}.`);
  assert(response.evidence?.quality.isLowConfidence === true, "Expected isLowConfidence=true.");
  assert(
    response.warnings.some((w) => w.includes("Search fallback activated")),
    "Expected plan fallback warning.",
  );

  console.log("PASS: Low confidence returns needs_fallback and logs fallback warning");
}

async function testRetrieverErrorReturnsFailed(): Promise<void> {
  console.log("\nTest: Retriever error returns failed response without crashing");

  const agent = new CustomerSupportAgent({
    classifier: {
      async classify(query) {
        return makeClassification(query);
      },
    },
    strategySelector: {
      select() {
        return makePlan();
      },
    },
    retriever: {
      async retrieve() {
        throw new Error("Database connection timeout");
      },
    },
  });

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Order return window?",
  });

  assert(response.status === "failed", `Expected failed, got ${response.status}.`);
  assert(response.data === null, "Expected data=null on failure.");
  assert(
    response.error === "Database connection timeout",
    "Expected original error message to be preserved.",
  );
  assert(response.confidence === 0, "Expected confidence=0.");

  console.log("PASS: Retriever error returns failed response without crashing");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Request validation");

  const agent = new CustomerSupportAgent();

  const cases: Array<() => Promise<unknown>> = [
    () => agent.execute({ tenantId: "   ", query: "hello" }),
    () => agent.execute({ tenantId: "t1", query: "   " }),
    () => agent.execute({ tenantId: "t1", query: "hello", topK: 0 }),
    () => agent.execute({ tenantId: "t1", query: "hello", topK: 101 }),
  ];

  for (const run of cases) {
    let threw = false;
    try {
      await run();
    } catch {
      threw = true;
    }
    assert(threw, "Expected validation error to be thrown.");
  }

  console.log("PASS: Request validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 6.1 Customer Support Agent Unit Tests ===");
  await testCompletedWithGroundedEvidence();
  await testEmptyEvidenceNeedsFallback();
  await testLowConfidenceNeedsFallbackAndWarningOnPlanFallback();
  await testRetrieverErrorReturnsFailed();
  await testValidation();
  console.log("\nALL PHASE 6.1 CUSTOMER SUPPORT AGENT TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
