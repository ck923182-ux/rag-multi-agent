import { randomUUID } from "node:crypto";

import { pool } from "../../database/postgres.js";

import { FuzzySearchService } from "./fuzzy-search.service.js";

import type {
  FuzzySearchInput,
  FuzzySearchResult,
} from "./fuzzy-search.types.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "fuzzy-search-test";

interface TestDocumentInput {
  title: string;
  status?: string;
}

interface TestVersionInput {
  documentId: string;
  versionNumber?: number;
  setAsCurrent?: boolean;
}

interface TestChunkInput {
  versionId: string;
  chunkIndex: number;
  content: string;
}

class FuzzySearchFixtures {
  readonly tenantId: string;
  readonly documentIds: string[] = [];
  readonly prefix = `${TEST_PREFIX}-${randomUUID()}`;

  constructor(tenantId: string) {
    this.tenantId = tenantId;
  }

  async createDocument(input: TestDocumentInput): Promise<string> {
    const documentId = randomUUID();

    await pool.query(
      `
      INSERT INTO kb_documents (
        id,
        tenant_id,
        title,
        source_type,
        status
      )
      VALUES ($1, $2, $3, 'test', $4)
      `,
      [
        documentId,
        this.tenantId,
        `${this.prefix}-${input.title}`,
        input.status ?? "active",
      ],
    );

    this.documentIds.push(documentId);

    return documentId;
  }

  async createVersion(input: TestVersionInput): Promise<string> {
    const versionId = randomUUID();

    await pool.query(
      `
      INSERT INTO kb_document_versions (
        id,
        document_id,
        version_number,
        content_hash,
        status
      )
      VALUES ($1, $2, $3, $4, 'pending')
      `,
      [
        versionId,
        input.documentId,
        input.versionNumber ?? 1,
        randomUUID().replaceAll("-", ""),
      ],
    );

    if (input.setAsCurrent ?? true) {
      await pool.query(
        `
        UPDATE kb_documents
        SET current_version_id = $1,
            updated_at = NOW()
        WHERE id = $2
          AND tenant_id = $3
        `,
        [versionId, input.documentId, this.tenantId],
      );
    }

    return versionId;
  }

  async createChunk(input: TestChunkInput): Promise<string> {
    const chunkId = randomUUID();

    await pool.query(
      `
      INSERT INTO kb_chunks (
        id,
        version_id,
        chunk_index,
        content,
        token_count
      )
      VALUES ($1, $2, $3, $4, $5)
      `,
      [chunkId, input.versionId, input.chunkIndex, input.content, 10],
    );

    return chunkId;
  }

  async cleanup(): Promise<void> {
    if (this.documentIds.length === 0) {
      return;
    }

    await pool.query(
      `
      DELETE FROM kb_documents
      WHERE tenant_id = $1
        AND id = ANY($2::UUID[])
        AND title LIKE $3
      `,
      [this.tenantId, this.documentIds, `${this.prefix}-%`],
    );
  }
}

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

async function getTestTenantId(): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `
    SELECT id
    FROM tenants
    WHERE slug = $1
    `,
    [TEST_TENANT_SLUG],
  );

  const tenant = result.rows[0];

  if (!tenant) {
    throw new Error(`Test tenant "${TEST_TENANT_SLUG}" was not found.`);
  }

  return tenant.id;
}

function createService(): FuzzySearchService {
  return new FuzzySearchService();
}

function createMockService(results: FuzzySearchResult[] = []) {
  let capturedInput: FuzzySearchInput | undefined;

  const service = new FuzzySearchService({
    async search(input: FuzzySearchInput): Promise<FuzzySearchResult[]> {
      capturedInput = input;
      return results;
    },
  });

  return {
    service,
    getCapturedInput: () => capturedInput,
  };
}

async function testServiceValidation(): Promise<void> {
  console.log("\nTest: Service input validation");

  const { service } = createMockService();
  const validTenantId = randomUUID();

  await expectError(
    () =>
      service.search({
        tenantId: "",
        query: "refund",
      }),
    "Tenant ID is required",
  );

  await expectError(
    () =>
      service.search({
        tenantId: validTenantId,
        query: "   ",
      }),
    "Search query is required",
  );

  await expectError(
    () =>
      service.search({
        tenantId: validTenantId,
        query: "ab",
      }),
    "at least 3 characters",
  );

  await expectError(
    () =>
      service.search({
        tenantId: validTenantId,
        query: "a".repeat(501),
      }),
    "500 characters",
  );

  console.log("PASS: Service input validation");
}

async function testTopKAndThresholdValidation(): Promise<void> {
  console.log("\nTest: Top-K and threshold validation");

  const { service } = createMockService();

  const baseInput: FuzzySearchInput = {
    tenantId: randomUUID(),
    query: "refund",
  };

  await expectError(
    () => service.search({ ...baseInput, topK: 0 }),
    "topK must be an integer",
  );

  await expectError(
    () => service.search({ ...baseInput, topK: 101 }),
    "topK must be an integer",
  );

  await expectError(
    () => service.search({ ...baseInput, topK: 1.5 }),
    "topK must be an integer",
  );

  await expectError(
    () => service.search({ ...baseInput, threshold: -0.1 }),
    "Threshold must be a number between 0 and 1",
  );

  await expectError(
    () => service.search({ ...baseInput, threshold: 1.1 }),
    "Threshold must be a number between 0 and 1",
  );

  await expectError(
    () => service.search({ ...baseInput, threshold: Number.NaN }),
    "Threshold must be a number between 0 and 1",
  );

  await expectError(
    () => service.search({ ...baseInput, threshold: Number.POSITIVE_INFINITY }),
    "Threshold must be a number between 0 and 1",
  );

  console.log("PASS: Top-K and threshold validation");
}

async function testServiceNormalizationAndDefaults(): Promise<void> {
  console.log("\nTest: Service normalization and defaults");

  const mockResult: FuzzySearchResult = {
    chunkId: randomUUID(),
    documentId: randomUUID(),
    versionId: randomUUID(),
    chunkIndex: 0,
    content: "Customer refund policy details.",
    tokenCount: 4,
    similarity: 0.85,
    source: {
      documentTitle: "Refund Policy",
      sourceType: "markdown",
      sourceUrl: null,
    },
  };

  const { service, getCapturedInput } = createMockService([mockResult]);
  const tenantId = randomUUID();

  const response = await service.search({
    tenantId: `  ${tenantId}  `,
    query: "  refnd  ",
  });

  const captured = getCapturedInput();

  assert(captured !== undefined, "Expected repository to be invoked.");
  assert(captured.tenantId === tenantId, "Expected trimmed tenantId.");
  assert(captured.query === "refnd", "Expected trimmed query.");
  assert(captured.topK === 5, "Expected default topK to be 5.");
  assert(captured.threshold === 0.3, "Expected default threshold to be 0.30.");

  assert(response.query === "refnd", "Expected trimmed query in response.");
  assert(response.totalResults === 1, "Expected totalResults to equal 1.");
  assert(
    response.results[0]?.similarity === 0.85,
    "Expected similarity score to pass through unchanged.",
  );

  console.log("PASS: Service normalization and defaults");
}

async function testExactAndTypoMatching(): Promise<void> {
  console.log("\nTest: Exact and typo-tolerant matching");

  const tenantId = await getTestTenantId();
  const fixtures = new FuzzySearchFixtures(tenantId);
  const token = `cancelspec${randomUUID().replaceAll("-", "").slice(0, 10)}`;

  try {
    const documentId = await fixtures.createDocument({
      title: "typo-matching",
    });
    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `Our ${token} cancellation policy allows full refunds within 30 days.`,
    });

    // Introduce a small typo by dropping a character in the middle.
    const typoQuery = token.slice(0, 6) + token.slice(7);

    const result = await createService().search({
      tenantId,
      query: typoQuery,
      threshold: 0.35,
    });

    assert(result.totalResults >= 1, "Expected typo query to match chunk.");
    assert(
      result.results.some((row) => row.content.includes(token)),
      "Expected matching chunk containing target keyword.",
    );
    assert(
      (result.results[0]?.similarity ?? 0) >= 0.35,
      "Expected similarity >= configured threshold.",
    );

    console.log("PASS: Exact and typo-tolerant matching");
  } finally {
    await fixtures.cleanup();
  }
}

async function testCaseInsensitiveMatching(): Promise<void> {
  console.log("\nTest: Case-insensitive matching");

  const tenantId = await getTestTenantId();
  const fixtures = new FuzzySearchFixtures(tenantId);
  const keyword = `fuzzcase${randomUUID().replaceAll("-", "").slice(0, 10)}`;

  try {
    const documentId = await fixtures.createDocument({
      title: "case-insensitive",
    });
    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `WARRANTY COVERAGE FOR ${keyword.toUpperCase()} ORDERS.`,
    });

    const result = await createService().search({
      tenantId,
      query: keyword.toLowerCase(),
      threshold: 0.5,
    });

    assert(
      result.results.some((row) =>
        row.content.toLowerCase().includes(keyword.toLowerCase()),
      ),
      "Expected case-insensitive fuzzy matching.",
    );

    console.log("PASS: Case-insensitive matching");
  } finally {
    await fixtures.cleanup();
  }
}

async function testSimilarityOrdering(): Promise<void> {
  console.log("\nTest: Similarity descending ordering");

  const tenantId = await getTestTenantId();
  const fixtures = new FuzzySearchFixtures(tenantId);
  const exactTerm = `shipexpress${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const closeTerm = `${exactTerm.slice(0, -2)}zz`;

  try {
    const documentId = await fixtures.createDocument({
      title: "similarity-ordering",
    });
    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `Standard delivery via ${closeTerm} carrier.`,
    });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 1,
      content: `Priority delivery via ${exactTerm} carrier.`,
    });

    const result = await createService().search({
      tenantId,
      query: exactTerm,
      threshold: 0.3,
    });

    assert(result.totalResults >= 2, "Expected at least two matching chunks.");
    assert(
      result.results[0]!.similarity >= result.results[1]!.similarity,
      "Results must be ordered by descending similarity.",
    );
    assert(
      result.results[0]!.content.includes(exactTerm),
      "Exact match must rank ahead of partial typo match.",
    );

    console.log("PASS: Similarity descending ordering");
  } finally {
    await fixtures.cleanup();
  }
}

async function testThresholdFiltering(): Promise<void> {
  console.log("\nTest: Threshold filtering");

  const tenantId = await getTestTenantId();
  const fixtures = new FuzzySearchFixtures(tenantId);
  const term = `billinginv${randomUUID().replaceAll("-", "").slice(0, 8)}`;

  try {
    const documentId = await fixtures.createDocument({
      title: "threshold-filtering",
    });
    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `Details for ${term} payment statements.`,
    });

    const noisyQuery = `${term.slice(0, 5)}xxxxx`;

    const strictResult = await createService().search({
      tenantId,
      query: noisyQuery,
      threshold: 0.9,
    });

    assert(
      strictResult.totalResults === 0,
      "High threshold should exclude low-similarity matches.",
    );

    console.log("PASS: Threshold filtering");
  } finally {
    await fixtures.cleanup();
  }
}

async function testDefaultAndCustomTopK(): Promise<void> {
  console.log("\nTest: Default and custom top-K");

  const tenantId = await getTestTenantId();
  const fixtures = new FuzzySearchFixtures(tenantId);
  const term = `topkitem${randomUUID().replaceAll("-", "").slice(0, 8)}`;

  try {
    const documentId = await fixtures.createDocument({
      title: "topk-test",
    });
    const versionId = await fixtures.createVersion({ documentId });

    for (let index = 0; index < 7; index += 1) {
      await fixtures.createChunk({
        versionId,
        chunkIndex: index,
        content: `Knowledge entry about ${term} record ${index}.`,
      });
    }

    const defaultResult = await createService().search({
      tenantId,
      query: term,
      threshold: 0.5,
    });

    assert(
      defaultResult.totalResults === 5,
      "Default topK should return at most five results.",
    );

    const customResult = await createService().search({
      tenantId,
      query: term,
      topK: 2,
      threshold: 0.5,
    });

    assert(
      customResult.totalResults === 2,
      "Custom topK should return exactly two results.",
    );

    console.log("PASS: Default and custom top-K");
  } finally {
    await fixtures.cleanup();
  }
}

async function testInactiveAndOldVersionFiltering(): Promise<void> {
  console.log("\nTest: Inactive document and old version filtering");

  const tenantId = await getTestTenantId();
  const fixtures = new FuzzySearchFixtures(tenantId);
  const inactiveTerm = `inactfuzz${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const oldVersionTerm = `oldverfuzz${randomUUID().replaceAll("-", "").slice(0, 8)}`;

  try {
    const inactiveDocId = await fixtures.createDocument({
      title: "inactive-document",
      status: "inactive",
    });
    const inactiveVersionId = await fixtures.createVersion({
      documentId: inactiveDocId,
    });
    await fixtures.createChunk({
      versionId: inactiveVersionId,
      chunkIndex: 0,
      content: `Inactive document containing ${inactiveTerm}.`,
    });

    const activeDocId = await fixtures.createDocument({
      title: "versioned-document",
    });
    const oldVersionId = await fixtures.createVersion({
      documentId: activeDocId,
      versionNumber: 1,
      setAsCurrent: false,
    });
    const currentVersionId = await fixtures.createVersion({
      documentId: activeDocId,
      versionNumber: 2,
      setAsCurrent: true,
    });

    await fixtures.createChunk({
      versionId: oldVersionId,
      chunkIndex: 0,
      content: `Deprecated chunk containing ${oldVersionTerm}.`,
    });
    await fixtures.createChunk({
      versionId: currentVersionId,
      chunkIndex: 0,
      content: "Current version shipping instructions.",
    });

    const inactiveResult = await createService().search({
      tenantId,
      query: inactiveTerm,
      threshold: 0.5,
    });
    assert(
      inactiveResult.totalResults === 0,
      "Inactive document must not appear in fuzzy search results.",
    );

    const oldVersionResult = await createService().search({
      tenantId,
      query: oldVersionTerm,
      threshold: 0.5,
    });
    assert(
      oldVersionResult.totalResults === 0,
      "Old version chunks must not appear in fuzzy search results.",
    );

    console.log("PASS: Inactive document and old version filtering");
  } finally {
    await fixtures.cleanup();
  }
}

async function testUnknownTenantIsolation(): Promise<void> {
  console.log("\nTest: Unknown tenant isolation");

  const result = await createService().search({
    tenantId: randomUUID(),
    query: `missing${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    threshold: 0.3,
  });

  assert(
    result.totalResults === 0,
    "Unknown tenant must not retrieve any documents.",
  );

  console.log("PASS: Unknown tenant isolation");
}

async function runFuzzySearchTests(): Promise<void> {
  const unitOnly = process.argv.includes("--unit");

  try {
    console.log("\n=== Fuzzy Search Service Unit Tests ===");

    await testServiceValidation();
    await testTopKAndThresholdValidation();
    await testServiceNormalizationAndDefaults();

    if (unitOnly) {
      console.log("\nALL FUZZY SEARCH UNIT TESTS PASSED");
      return;
    }

    console.log("\n=== Fuzzy Search Repository Integration Tests ===");

    await testExactAndTypoMatching();
    await testCaseInsensitiveMatching();
    await testSimilarityOrdering();
    await testThresholdFiltering();
    await testDefaultAndCustomTopK();
    await testInactiveAndOldVersionFiltering();
    await testUnknownTenantIsolation();

    console.log("\nALL FUZZY SEARCH TESTS PASSED");
  } finally {
    if (!unitOnly) {
      await pool.end();
    }
  }
}

await runFuzzySearchTests();
