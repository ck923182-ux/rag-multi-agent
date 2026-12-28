import { randomUUID } from "node:crypto";

import { pool } from "../database/postgres.js";
import { queryClassifierService } from "./query-classifier.service.js";
import { strategySelectorService } from "./strategy-selector.service.js";
import { SearchRetrievalService } from "./search-retrieval.service.js";
import type {
  SearchServiceInput,
  SearchServiceResponse,
  SearchServiceResult,
} from "./search.types.js";
import type { SelectedSearchPlan } from "./strategy-selector.types.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "phase5-retrieval-test";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeResult(chunkId: string, score = 0.8): SearchServiceResult {
  return {
    chunkId,
    documentId: `doc-${chunkId}`,
    versionId: `ver-${chunkId}`,
    chunkIndex: 0,
    content: `Content for ${chunkId}`,
    tokenCount: 6,
    score,
    baseScore: score,
    originalRank: 1,
    finalRank: 1,
    matchedBy: ["fts"],
    matchedQueries: ["refund"],
    source: {
      documentTitle: "Policy",
      sourceType: "markdown",
      sourceUrl: null,
    },
  };
}

function makeResponse(
  input: SearchServiceInput,
  results: SearchServiceResult[],
): SearchServiceResponse {
  return {
    requestId: randomUUID(),
    tenantId: input.tenantId,
    query: input.query,
    normalizedQuery: input.query.trim(),
    profile: input.profile ?? "production_default",
    expandedQueries: [input.query],
    strategiesRequested: ["fts"],
    strategiesSucceeded: ["fts"],
    usedFallback: false,
    reranked: false,
    rerankerProvider: null,
    totalResults: results.length,
    latencyMs: 1.2,
    timings: [
      {
        strategy: "fts",
        latencyMs: 1.2,
        resultCount: results.length,
        succeeded: true,
      },
    ],
    errors: [],
    results,
  };
}

const samplePlan: SelectedSearchPlan = {
  profile: "exact",
  strategies: ["sql"],
  fallbackProfile: "keyword",
  enableQueryExpansion: false,
  enableReranking: false,
  maxExpansions: 0,
  fuzzyThreshold: 0.3,
  basedOnIntent: "exact_lookup",
  confidence: 0.88,
  wasOverridden: false,
  reason: "Exact lookup test plan.",
};

async function testPrimaryRetrievalAndOverFetch(): Promise<void> {
  console.log("\nTest: Primary retrieval over-fetches candidate pool");

  let capturedTopK = 0;

  const service = new SearchRetrievalService({
    search: {
      async search(input) {
        capturedTopK = input.topK ?? 0;
        return makeResponse(input, [makeResult("c1", 0.9)]);
      },
    },
  });

  const response = await service.retrieve({
    tenantId: randomUUID(),
    query: "ORD-12345",
    plan: samplePlan,
    topK: 6,
  });

  assert(capturedTopK === 12, `Expected over-fetch pool=12, got ${capturedTopK}.`);
  assert(!response.usedPlanFallback, "Expected no fallback when primary succeeds.");
  assert(response.fallbackTrigger === "none", "Expected fallbackTrigger=none.");
  assert(response.executedProfile === "exact", "Expected executedProfile=exact.");
  assert(response.totalCandidates === 1, "Expected 1 retrieved candidate.");

  console.log("PASS: Primary retrieval over-fetches candidate pool");
}

async function testFallbackOnEmptyResults(): Promise<void> {
  console.log("\nTest: Automatic fallback when primary returns empty results");

  const calledProfiles: string[] = [];

  const service = new SearchRetrievalService({
    search: {
      async search(input) {
        calledProfiles.push(input.profile ?? "");
        if (input.profile === "exact") {
          return makeResponse(input, []);
        }
        return makeResponse(input, [makeResult("fallback-hit", 0.6)]);
      },
    },
  });

  const response = await service.retrieve({
    tenantId: randomUUID(),
    query: "ORD-12345",
    plan: samplePlan,
  });

  assert(
    calledProfiles.join(",") === "exact,keyword",
    `Expected exact -> keyword fallback sequence, got ${calledProfiles.join(",")}.`,
  );
  assert(response.usedPlanFallback, "Expected usedPlanFallback=true.");
  assert(
    response.fallbackTrigger === "empty_results",
    "Expected fallbackTrigger=empty_results.",
  );
  assert(response.executedProfile === "keyword", "Expected executedProfile=keyword.");
  assert(
    response.candidates[0]?.chunkId === "fallback-hit",
    "Expected fallback candidate to be returned.",
  );

  console.log("PASS: Automatic fallback when primary returns empty results");
}

async function testFallbackOnPrimaryError(): Promise<void> {
  console.log("\nTest: Automatic fallback when primary throws an error");

  const service = new SearchRetrievalService({
    search: {
      async search(input) {
        if (input.profile === "exact") {
          throw new Error("Primary SQL lookup timeout");
        }
        return makeResponse(input, [makeResult("recovered", 0.7)]);
      },
    },
  });

  const response = await service.retrieve({
    tenantId: randomUUID(),
    query: "ORD-12345",
    plan: samplePlan,
  });

  assert(response.usedPlanFallback, "Expected usedPlanFallback=true.");
  assert(
    response.fallbackTrigger === "primary_error",
    "Expected fallbackTrigger=primary_error.",
  );
  assert(
    response.errors.some((e) => e.message.includes("timeout")),
    "Expected primary error to be captured in errors list.",
  );
  assert(
    response.candidates[0]?.chunkId === "recovered",
    "Expected recovered candidate from fallback profile.",
  );

  console.log("PASS: Automatic fallback when primary throws an error");
}

async function testDisableFallbackOnEmpty(): Promise<void> {
  console.log("\nTest: fallbackOnEmpty=false skips fallback call");

  let calls = 0;

  const service = new SearchRetrievalService({
    search: {
      async search(input) {
        calls += 1;
        return makeResponse(input, []);
      },
    },
  });

  const response = await service.retrieve({
    tenantId: randomUUID(),
    query: "ORD-12345",
    plan: samplePlan,
    fallbackOnEmpty: false,
  });

  assert(calls === 1, "Expected only primary call when fallbackOnEmpty=false.");
  assert(!response.usedPlanFallback, "Expected usedPlanFallback=false.");

  console.log("PASS: fallbackOnEmpty=false skips fallback call");
}

async function testLiveDbClassifySelectRetrievePipeline(): Promise<void> {
  console.log("\nTest: Live DB pipeline (5.2 classify -> 5.3 select -> 5.4 retrieve)");

  const tenantResult = await pool.query<{ id: string }>(
    `SELECT id FROM tenants WHERE slug = $1`,
    [TEST_TENANT_SLUG],
  );
  const tenant = tenantResult.rows[0];
  if (!tenant) {
    throw new Error(`Test tenant "${TEST_TENANT_SLUG}" not found.`);
  }

  const orderCode = `ORD-${Math.floor(10000 + Math.random() * 89999)}`;
  const documentId = randomUUID();
  const versionId = randomUUID();
  const chunkId = randomUUID();

  try {
    await pool.query(
      `INSERT INTO kb_documents (id, tenant_id, title, source_type, status) VALUES ($1, $2, $3, 'test', 'active')`,
      [documentId, tenant.id, `${TEST_PREFIX}-${randomUUID()}`],
    );
    await pool.query(
      `INSERT INTO kb_document_versions (id, document_id, version_number, content_hash, status) VALUES ($1, $2, 1, $3, 'pending')`,
      [versionId, documentId, randomUUID().replaceAll("-", "")],
    );
    await pool.query(
      `UPDATE kb_documents SET current_version_id = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3`,
      [versionId, documentId, tenant.id],
    );
    await pool.query(
      `INSERT INTO kb_chunks (id, version_id, chunk_index, content, token_count) VALUES ($1, $2, 0, $3, 12)`,
      [chunkId, versionId, `Order reference ${orderCode} is eligible for express return.`],
    );

    const classification = await queryClassifierService.classify(orderCode);
    const plan = strategySelectorService.select(classification);
    const retrieval = await new SearchRetrievalService().retrieve({
      tenantId: tenant.id,
      query: orderCode,
      plan,
      topK: 3,
    });

    assert(plan.profile === "exact", "Expected exact profile for order code.");
    assert(retrieval.executedProfile === "exact", "Expected exact profile executed.");
    assert(
      retrieval.candidates.some((c) => c.chunkId === chunkId),
      "Expected inserted order-code chunk in retrieval candidates.",
    );

    console.log("PASS: Live DB pipeline (5.2 classify -> 5.3 select -> 5.4 retrieve)");
  } finally {
    await pool.query(
      `DELETE FROM kb_documents WHERE id = $1 AND tenant_id = $2`,
      [documentId, tenant.id],
    );
  }
}

async function runRetrievalTests(): Promise<void> {
  const unitOnly = process.argv.includes("--unit");

  try {
    console.log("\n=== Phase 5.4 Retrieval Unit Tests ===");
    await testPrimaryRetrievalAndOverFetch();
    await testFallbackOnEmptyResults();
    await testFallbackOnPrimaryError();
    await testDisableFallbackOnEmpty();

    if (unitOnly) {
      console.log("\nALL PHASE 5.4 RETRIEVAL UNIT TESTS PASSED");
      return;
    }

    console.log("\n=== Phase 5.4 Retrieval Integration Tests ===");
    await testLiveDbClassifySelectRetrievePipeline();

    console.log("\nALL PHASE 5.4 RETRIEVAL TESTS PASSED");
  } finally {
    if (!unitOnly) {
      await pool.end();
    }
  }
}

await runRetrievalTests();
