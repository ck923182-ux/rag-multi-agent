import { randomUUID } from "node:crypto";

import { HybridSearchService } from "./hybrid-search.service.js";
import type { HybridSearchDependencies } from "./hybrid-search.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function expectError(
  operation: () => Promise<unknown>,
  expectedMessage: string,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert(
      message.includes(expectedMessage),
      `Expected "${expectedMessage}", received "${message}".`,
    );
    return;
  }

  throw new Error(
    `Expected error containing "${expectedMessage}", but no error was thrown.`,
  );
}

const sharedSource = {
  documentTitle: "Policy Guide",
  sourceType: "markdown",
  sourceUrl: null,
};

function createMockDeps(): HybridSearchDependencies {
  return {
    sql: {
      async search({ query }) {
        return {
          query,
          totalResults: 1,
          results: [
            {
              chunkId: "chunk-c",
              documentId: "doc-c",
              versionId: "ver-c",
              chunkIndex: 0,
              content: "SQL exact refund match.",
              tokenCount: 4,
              source: sharedSource,
            },
          ],
        };
      },
    },
    fts: {
      async search({ query }) {
        return {
          query,
          totalResults: 2,
          results: [
            {
              chunkId: "chunk-b",
              documentId: "doc-b",
              versionId: "ver-b",
              chunkIndex: 0,
              content: "Refund policy processing within 5 business days.",
              tokenCount: 7,
              rank: 0.9,
              source: sharedSource,
            },
            {
              chunkId: "chunk-a",
              documentId: "doc-a",
              versionId: "ver-a",
              chunkIndex: 0,
              content: "General customer support details.",
              tokenCount: 4,
              rank: 0.4,
              source: sharedSource,
            },
          ],
        };
      },
    },
    semantic: {
      async retrieve({ tenantId, query }) {
        return {
          tenantId,
          query,
          modelInfo: {
            provider: "huggingface-local",
            model: "intfloat/multilingual-e5-small",
            dimensions: 384,
          },
          totalResults: 2,
          chunks: [
            {
              chunkId: "chunk-b",
              documentId: "doc-b",
              versionId: "ver-b",
              chunkIndex: 0,
              content: "Refund policy processing within 5 business days.",
              tokenCount: 7,
              distance: 0.1,
              similarity: 0.9,
              source: sharedSource,
            },
            {
              chunkId: "chunk-d",
              documentId: "doc-d",
              versionId: "ver-d",
              chunkIndex: 0,
              content: "Money back guarantee instructions.",
              tokenCount: 4,
              distance: 0.25,
              similarity: 0.75,
              source: sharedSource,
            },
          ],
        };
      },
    },
    fuzzy: {
      async search({ query }) {
        return {
          query,
          totalResults: 1,
          results: [
            {
              chunkId: "chunk-b",
              documentId: "doc-b",
              versionId: "ver-b",
              chunkIndex: 0,
              content: "Refund policy processing within 5 business days.",
              tokenCount: 7,
              similarity: 0.7,
              source: sharedSource,
            },
          ],
        };
      },
    },
  };
}

async function testHybridRrfFusion(): Promise<void> {
  console.log("\nTest: Hybrid search with RRF fusion");

  const service = new HybridSearchService(createMockDeps());
  const response = await service.search({
    tenantId: randomUUID(),
    query: "refund policy",
    topK: 3,
    fusionMode: "rrf",
  });

  assert(response.fusionMode === "rrf", "Expected RRF fusion mode.");
  assert(
    response.strategiesSucceeded.length === 3,
    "Expected all 3 default strategies to succeed.",
  );
  assert(response.errors.length === 0, "Expected no strategy errors.");
  assert(response.results.length === 3, "Expected topK=3 results.");
  assert(
    response.results[0]?.chunkId === "chunk-b",
    "Expected chunk matched by all 3 strategies to rank first.",
  );
  assert(
    response.results[0]!.matchedBy.length === 3,
    "Expected matchedBy to list all 3 contributing strategies.",
  );
  assert(
    response.results[0]!.rawScores.semantic === 0.9,
    "Expected raw semantic score to be preserved.",
  );
  assert(
    response.results[0]!.ranks.fts === 1,
    "Expected FTS rank to be preserved.",
  );

  console.log("PASS: Hybrid search with RRF fusion");
}

async function testHybridWeightedFusion(): Promise<void> {
  console.log("\nTest: Hybrid search with weighted fusion");

  const service = new HybridSearchService(createMockDeps());
  const response = await service.search({
    tenantId: randomUUID(),
    query: "refund policy",
    strategies: ["semantic", "fts", "sql"],
    fusionMode: "weighted",
    topK: 4,
  });

  assert(response.fusionMode === "weighted", "Expected weighted fusion mode.");
  assert(
    response.results[0]?.chunkId === "chunk-b",
    "Expected highest combined normalized score chunk first.",
  );
  assert(
    response.results[0]!.score > 0 && response.results[0]!.score <= 1,
    "Expected weighted normalized score in (0, 1].",
  );
  assert(
    response.results.some((r) => r.chunkId === "chunk-c"),
    "Expected SQL candidate to be included.",
  );

  console.log("PASS: Hybrid search with weighted fusion");
}

async function testPartialStrategyFallback(): Promise<void> {
  console.log("\nTest: Hybrid search partial strategy failure fallback");

  const deps = createMockDeps();
  deps.semantic = {
    async retrieve() {
      throw new Error("Embedding service unavailable");
    },
  };

  const service = new HybridSearchService(deps);
  const response = await service.search({
    tenantId: randomUUID(),
    query: "refund policy",
    topK: 3,
  });

  assert(
    response.errors.length === 1 && response.errors[0]?.strategy === "semantic",
    "Expected semantic failure to be recorded.",
  );
  assert(
    response.strategiesSucceeded.includes("fts") &&
      response.strategiesSucceeded.includes("fuzzy"),
    "Expected FTS and fuzzy to still succeed.",
  );
  assert(
    response.results[0]?.chunkId === "chunk-b",
    "Expected fallback strategies to return top match.",
  );

  console.log("PASS: Hybrid search partial strategy failure fallback");
}

async function testAllStrategiesFailThrows(): Promise<void> {
  console.log("\nTest: Hybrid search throws when all strategies fail");

  const service = new HybridSearchService({
    fts: {
      async search() {
        throw new Error("FTS down");
      },
    },
    fuzzy: {
      async search() {
        throw new Error("Fuzzy down");
      },
    },
  });

  await expectError(
    () =>
      service.search({
        tenantId: randomUUID(),
        query: "refund",
        strategies: ["fts", "fuzzy"],
      }),
    "All hybrid search strategies failed",
  );

  console.log("PASS: Hybrid search throws when all strategies fail");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Hybrid search input validation");

  const service = new HybridSearchService(createMockDeps());
  const tenantId = randomUUID();

  await expectError(
    () => service.search({ tenantId: "", query: "refund" }),
    "Tenant ID is required",
  );

  await expectError(
    () => service.search({ tenantId, query: "  " }),
    "Search query is required",
  );

  await expectError(
    () => service.search({ tenantId, query: "refund", strategies: [] }),
    "At least one search strategy",
  );

  await expectError(
    () => service.search({ tenantId, query: "refund", weights: { fts: -1 } }),
    "non-negative finite number",
  );

  await expectError(
    () => service.search({ tenantId, query: "refund", topK: 0 }),
    "topK must be an integer",
  );

  console.log("PASS: Hybrid search input validation");
}

async function runHybridSearchTests(): Promise<void> {
  console.log("\n=== Hybrid Search Unit Tests ===");
  await testValidation();
  await testHybridRrfFusion();
  await testHybridWeightedFusion();
  await testPartialStrategyFallback();
  await testAllStrategiesFailThrows();
  console.log("\nALL HYBRID SEARCH TESTS PASSED");
}

await runHybridSearchTests();
