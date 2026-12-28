import { randomUUID } from "node:crypto";

import { HybridSearchService } from "./hybrid-search.service.js";
import type { HybridSearchDependencies } from "./hybrid-search.service.js";
import { ProductionSearchService } from "./production-search.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

const sourceRefund = {
  documentTitle: "Refund Policy",
  sourceType: "markdown",
  sourceUrl: "https://example.com/refunds",
};

const sourceShipping = {
  documentTitle: "Shipping FAQ",
  sourceType: "markdown",
  sourceUrl: null,
};

function createMockHybridDeps(
  failSemantic = false,
): HybridSearchDependencies {
  return {
    sql: {
      async search({ query }) {
        return {
          query,
          totalResults: 1,
          results: [
            {
              chunkId: "c-refund",
              documentId: "d-refund",
              versionId: "v-refund",
              chunkIndex: 0,
              content: "Full refund policy within 30 days of order delivery.",
              tokenCount: 10,
              source: sourceRefund,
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
              chunkId: "c-shipping",
              documentId: "d-shipping",
              versionId: "v-shipping",
              chunkIndex: 0,
              content: "Orders ship within 2 business days.",
              tokenCount: 6,
              rank: 0.7,
              source: sourceShipping,
            },
            {
              chunkId: "c-refund",
              documentId: "d-refund",
              versionId: "v-refund",
              chunkIndex: 0,
              content: "Full refund policy within 30 days of order delivery.",
              tokenCount: 10,
              rank: 0.65,
              source: sourceRefund,
            },
          ],
        };
      },
    },
    semantic: {
      async retrieve({ tenantId, query }) {
        if (failSemantic) {
          throw new Error("Local embedding model offline");
        }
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
              chunkId: "c-refund",
              documentId: "d-refund",
              versionId: "v-refund",
              chunkIndex: 0,
              content: "Full refund policy within 30 days of order delivery.",
              tokenCount: 10,
              distance: 0.08,
              similarity: 0.92,
              source: sourceRefund,
            },
            {
              chunkId: "c-shipping",
              documentId: "d-shipping",
              versionId: "v-shipping",
              chunkIndex: 0,
              content: "Orders ship within 2 business days.",
              tokenCount: 6,
              distance: 0.4,
              similarity: 0.6,
              source: sourceShipping,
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
              chunkId: "c-refund",
              documentId: "d-refund",
              versionId: "v-refund",
              chunkIndex: 0,
              content: "Full refund policy within 30 days of order delivery.",
              tokenCount: 10,
              similarity: 0.81,
              source: sourceRefund,
            },
          ],
        };
      },
    },
  };
}

async function testProductionDefaultPipeline(): Promise<void> {
  console.log("\nTest: Production default pipeline (expand + hybrid RRF + rerank)");

  const service = new ProductionSearchService({
    hybrid: new HybridSearchService(createMockHybridDeps(false)),
  });

  const response = await service.search({
    tenantId: randomUUID(),
    query: "How do I get a refund policy?",
    topK: 2,
  });

  assert(
    response.profile === "production_default",
    "Expected default profile to be production_default.",
  );
  assert(
    response.expandedQueries.length > 1,
    "Expected query expansion to generate additional query variants.",
  );
  assert(response.reranked === true, "Expected reranking to be enabled.");
  assert(!response.usedFallback, "Expected no fallback when all retrievers succeed.");
  assert(
    response.results[0]?.chunkId === "c-refund",
    "Expected refund policy chunk to rank #1.",
  );
  assert(
    response.results[0]!.rerankBreakdown !== undefined,
    "Expected rerank breakdown metadata to be attached.",
  );
  assert(
    response.results[0]!.matchedBy.length === 3,
    "Expected matchedBy to include all 3 retrievers.",
  );

  console.log("PASS: Production default pipeline (expand + hybrid RRF + rerank)");
}

async function testProductionFallbackWhenSemanticFails(): Promise<void> {
  console.log("\nTest: Production pipeline degrades gracefully when semantic fails");

  const service = new ProductionSearchService({
    hybrid: new HybridSearchService(createMockHybridDeps(true)),
  });

  const response = await service.search({
    tenantId: randomUUID(),
    query: "refund policy",
    topK: 2,
    enableQueryExpansion: false,
  });

  assert(response.usedFallback === true, "Expected usedFallback=true.");
  assert(
    response.errors.some((e) => e.strategy === "semantic"),
    "Expected semantic error to be reported.",
  );
  assert(
    response.strategiesSucceeded.includes("fts") &&
      response.strategiesSucceeded.includes("fuzzy"),
    "Expected FTS and fuzzy strategies to carry the fallback response.",
  );
  assert(
    response.results[0]?.chunkId === "c-refund",
    "Expected fallback + reranker to still return refund chunk #1.",
  );

  console.log("PASS: Production pipeline degrades gracefully when semantic fails");
}

async function testSingleStrategyProfile(): Promise<void> {
  console.log("\nTest: Single-strategy profile skips expansion and reranking");

  const service = new ProductionSearchService({
    hybrid: new HybridSearchService(createMockHybridDeps(false)),
  });

  const response = await service.search({
    tenantId: randomUUID(),
    query: "refund policy",
    profile: "exact",
  });

  assert(response.expandedQueries.length === 1, "Exact profile should not expand.");
  assert(response.reranked === false, "Exact profile should not rerank.");
  assert(
    response.strategiesRequested.length === 1 &&
      response.strategiesRequested[0] === "sql",
    "Exact profile should run SQL strategy only.",
  );

  console.log("PASS: Single-strategy profile skips expansion and reranking");
}

async function runProductionSearchTests(): Promise<void> {
  console.log("\n=== Production Search Strategy Unit Tests ===");
  await testProductionDefaultPipeline();
  await testProductionFallbackWhenSemanticFails();
  await testSingleStrategyProfile();
  console.log("\nALL PRODUCTION SEARCH TESTS PASSED");
}

await runProductionSearchTests();
