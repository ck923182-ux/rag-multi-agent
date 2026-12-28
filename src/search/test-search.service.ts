import { randomUUID } from "node:crypto";

import type {
  ProductionSearchInput,
  ProductionSearchResponse,
} from "../knowledge-base/search/index.js";

import { pool } from "../database/postgres.js";
import { SearchService } from "./search.service.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "phase5-search-service-test";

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

function createMockEngine(
  overrides: Partial<ProductionSearchResponse> = {},
) {
  let capturedInput: ProductionSearchInput | undefined;

  const searchEngine = {
    async search(
      input: ProductionSearchInput,
    ): Promise<ProductionSearchResponse> {
      capturedInput = input;

      return {
        query: input.query,
        profile: input.profile ?? "production_default",
        expandedQueries: [input.query],
        strategiesRequested: ["semantic", "fts", "fuzzy"],
        strategiesSucceeded: ["semantic", "fts", "fuzzy"],
        usedFallback: false,
        reranked: true,
        rerankerProvider: "local-lexical-reranker",
        totalResults: 2,
        totalLatencyMs: 12.5,
        timings: [
          {
            strategy: "fts",
            latencyMs: 3.1,
            resultCount: 2,
            succeeded: true,
          },
        ],
        errors: [],
        results: [
          {
            chunkId: "chunk-high",
            documentId: "doc-1",
            versionId: "ver-1",
            chunkIndex: 0,
            content: "Refunds are processed within 5 business days.",
            tokenCount: 8,
            score: 0.85,
            baseScore: 0.03,
            originalRank: 1,
            finalRank: 1,
            matchedBy: ["semantic", "fts", "fuzzy"],
            matchedQueries: [input.query],
            source: {
              documentTitle: "Refund Policy",
              sourceType: "markdown",
              sourceUrl: "https://example.com/refunds",
            },
          },
          {
            chunkId: "chunk-low",
            documentId: "doc-2",
            versionId: "ver-2",
            chunkIndex: 0,
            content: "General FAQ page.",
            tokenCount: 3,
            score: 0.25,
            baseScore: 0.01,
            originalRank: 2,
            finalRank: 2,
            matchedBy: ["fuzzy"],
            matchedQueries: [input.query],
            source: {
              documentTitle: "FAQ",
              sourceType: "markdown",
              sourceUrl: null,
            },
          },
        ],
        ...overrides,
      };
    },
  };

  return {
    service: new SearchService({ searchEngine }),
    getCapturedInput: () => capturedInput,
  };
}

async function testInputValidation(): Promise<void> {
  console.log("\nTest: SearchService input validation");

  const { service } = createMockEngine();
  const tenantId = randomUUID();

  await expectError(
    () => service.search({ tenantId: "   ", query: "refund" }),
    "Tenant ID is required",
  );

  await expectError(
    () => service.search({ tenantId, query: "   " }),
    "Search query is required",
  );

  await expectError(
    () => service.search({ tenantId, query: "a".repeat(501) }),
    "500 characters",
  );

  await expectError(
    () => service.search({ tenantId, query: "refund", topK: 0 }),
    "topK must be an integer",
  );

  await expectError(
    () => service.search({ tenantId, query: "refund", topK: 101 }),
    "topK must be an integer",
  );

  await expectError(
    () => service.search({ tenantId, query: "refund", minScore: Number.NaN }),
    "minScore must be a finite number",
  );

  await expectError(
    () =>
      service.search({
        tenantId,
        query: "refund",
        agentRunId: randomUUID(),
      }),
    "agentId is required when agentRunId is provided",
  );

  console.log("PASS: SearchService input validation");
}

async function testNormalizationDefaultsAndForwarding(): Promise<void> {
  console.log("\nTest: Normalization, defaults, and option forwarding");

  const { service, getCapturedInput } = createMockEngine();
  const tenantId = randomUUID();
  const agentId = randomUUID();
  const agentRunId = randomUUID();

  const response = await service.search({
    tenantId: `  ${tenantId}  `,
    query: "   refund    policy   details   ",
    agentId: ` ${agentId} `,
    agentRunId: ` ${agentRunId} `,
    enableQueryExpansion: false,
    fuzzyThreshold: 0.4,
  });

  const captured = getCapturedInput();

  assert(captured !== undefined, "Expected underlying engine to be called.");
  assert(captured.tenantId === tenantId, "Expected trimmed tenantId.");
  assert(
    captured.query === "refund policy details",
    "Expected whitespace-normalized query passed to engine.",
  );
  assert(captured.topK === 5, "Expected default topK=5.");
  assert(
    captured.profile === "production_default",
    "Expected default profile=production_default.",
  );
  assert(
    captured.enableQueryExpansion === false,
    "Expected enableQueryExpansion override to be forwarded.",
  );
  assert(
    captured.fuzzyThreshold === 0.4,
    "Expected fuzzyThreshold override to be forwarded.",
  );

  assert(response.requestId.length > 0, "Expected generated requestId.");
  assert(response.tenantId === tenantId, "Expected trimmed tenantId in response.");
  assert(
    response.normalizedQuery === "refund policy details",
    "Expected normalizedQuery in response.",
  );
  assert(response.agentId === agentId, "Expected trimmed agentId in response.");
  assert(
    response.agentRunId === agentRunId,
    "Expected trimmed agentRunId in response.",
  );
  assert(response.totalResults === 2, "Expected 2 results.");

  console.log("PASS: Normalization, defaults, and option forwarding");
}

async function testMinScoreFilteringAndRerankNumbers(): Promise<void> {
  console.log("\nTest: minScore filtering re-indexes finalRank");

  const { service } = createMockEngine();

  const response = await service.search({
    tenantId: randomUUID(),
    query: "refund policy",
    minScore: 0.5,
  });

  assert(response.totalResults === 1, "Expected low-scoring chunk to be filtered out.");
  assert(
    response.results[0]?.chunkId === "chunk-high",
    "Expected high-scoring chunk to remain.",
  );
  assert(
    response.results[0]?.finalRank === 1,
    "Expected filtered results to maintain sequential finalRank.",
  );

  console.log("PASS: minScore filtering re-indexes finalRank");
}

async function testLiveDatabaseKeywordProfile(): Promise<void> {
  console.log("\nTest: Live PostgreSQL integration (profile=keyword)");

  const tenantResult = await pool.query<{ id: string }>(
    `SELECT id FROM tenants WHERE slug = $1`,
    [TEST_TENANT_SLUG],
  );
  const tenant = tenantResult.rows[0];
  if (!tenant) {
    throw new Error(`Test tenant "${TEST_TENANT_SLUG}" not found.`);
  }

  const keyword = `phase5svc${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const documentId = randomUUID();
  const versionId = randomUUID();
  const chunkId = randomUUID();

  try {
    await pool.query(
      `
      INSERT INTO kb_documents (id, tenant_id, title, source_type, status)
      VALUES ($1, $2, $3, 'test', 'active')
      `,
      [documentId, tenant.id, `${TEST_PREFIX}-${randomUUID()}`],
    );

    await pool.query(
      `
      INSERT INTO kb_document_versions (id, document_id, version_number, content_hash, status)
      VALUES ($1, $2, 1, $3, 'pending')
      `,
      [versionId, documentId, randomUUID().replaceAll("-", "")],
    );

    await pool.query(
      `
      UPDATE kb_documents
      SET current_version_id = $1, updated_at = NOW()
      WHERE id = $2 AND tenant_id = $3
      `,
      [versionId, documentId, tenant.id],
    );

    await pool.query(
      `
      INSERT INTO kb_chunks (id, version_id, chunk_index, content, token_count)
      VALUES ($1, $2, 0, $3, 10)
      `,
      [chunkId, versionId, `Search service verification entry for ${keyword}.`],
    );

    const service = new SearchService();
    const response = await service.search({
      tenantId: tenant.id,
      query: `  ${keyword}  `,
      profile: "keyword",
      topK: 3,
    });

    assert(response.profile === "keyword", "Expected profile=keyword.");
    assert(
      response.strategiesSucceeded.includes("fts"),
      "Expected FTS strategy to succeed.",
    );
    assert(
      response.results.some((item) => item.chunkId === chunkId),
      "Expected inserted chunk to be returned via SearchService.",
    );

    console.log("PASS: Live PostgreSQL integration (profile=keyword)");
  } finally {
    await pool.query(
      `DELETE FROM kb_documents WHERE id = $1 AND tenant_id = $2`,
      [documentId, tenant.id],
    );
  }
}

async function runSearchServiceTests(): Promise<void> {
  const unitOnly = process.argv.includes("--unit");

  try {
    console.log("\n=== Phase 5.1 Search Service Unit Tests ===");
    await testInputValidation();
    await testNormalizationDefaultsAndForwarding();
    await testMinScoreFilteringAndRerankNumbers();

    if (unitOnly) {
      console.log("\nALL PHASE 5.1 SEARCH SERVICE UNIT TESTS PASSED");
      return;
    }

    console.log("\n=== Phase 5.1 Search Service Integration Tests ===");
    await testLiveDatabaseKeywordProfile();

    console.log("\nALL PHASE 5.1 SEARCH SERVICE TESTS PASSED");
  } finally {
    if (!unitOnly) {
      await pool.end();
    }
  }
}

await runSearchServiceTests();
