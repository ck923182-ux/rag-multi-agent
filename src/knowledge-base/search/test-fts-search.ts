
import { randomUUID } from "node:crypto";

import { pool } from "../../database/postgres.js";

import { FtsSearchService } from "./fts-search.service.js";

import type { FtsSearchInput } from "./fts-search.types.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "fts-search-test";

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

class FtsSearchFixtures {
  readonly searchKeyword = `ftssearch${randomUUID().replaceAll("-", "")}`;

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

function createService(): FtsSearchService {
  return new FtsSearchService();
}

async function testKeywordMatching(): Promise<void> {
  console.log("\nTest: Keyword matching");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "keyword-matching",
    });

    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `Our ${fixtures.searchKeyword} policy provides customer assistance.`,
    });

    const result = await createService().search({
      tenantId,
      query: fixtures.searchKeyword,
    });

    assert(result.totalResults === 1, "Expected exactly one matching chunk.");

    assert(
      result.results[0]?.content.includes(fixtures.searchKeyword),
      "Expected matching keyword content.",
    );

    assert(
      (result.results[0]?.rank ?? 0) > 0,
      "Expected a positive relevance rank.",
    );

    console.log("PASS: Keyword matching");
  } finally {
    await fixtures.cleanup();
  }
}

async function testEnglishStemming(): Promise<void> {
  console.log("\nTest: English stemming");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "english-stemming",
    });

    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `Customers are ${fixtures.searchKeyword} and running support operations.`,
    });

    const result = await createService().search({
      tenantId,
      query: "run",
    });

    assert(
      result.results.some((item) =>
        item.content.includes("running"),
      ),
      "Expected English stemming to match run with running.",
    );

    console.log("PASS: English stemming");
  } finally {
    await fixtures.cleanup();
  }
}

async function testRelevanceRanking(): Promise<void> {
  console.log("\nTest: Relevance ranking");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "relevance-ranking",
    });

    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `${fixtures.searchKeyword} customer support.`,
    });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 1,
      content: `${fixtures.searchKeyword} ${fixtures.searchKeyword} ${fixtures.searchKeyword} customer support.`,
    });

    const result = await createService().search({
      tenantId,
      query: fixtures.searchKeyword,
    });

    assert(
      result.totalResults === 2,
      "Expected two matching chunks.",
    );

    assert(
      result.results[0]!.rank >= result.results[1]!.rank,
      "Results must be ordered by descending relevance.",
    );

    assert(
      result.results[0]!.content.split(fixtures.searchKeyword).length >
        result.results[1]!.content.split(fixtures.searchKeyword).length,
      "Expected the more frequent keyword match to rank first.",
    );

    console.log("PASS: Relevance ranking");
  } finally {
    await fixtures.cleanup();
  }
}

async function testNoMatchingResults(): Promise<void> {
  console.log("\nTest: No matching results");

  const tenantId = await getTestTenantId();

  const result = await createService().search({
    tenantId,
    query: `missing${randomUUID().replaceAll("-", "")}`,
  });

  assert(result.totalResults === 0, "Expected zero matching results.");
  assert(result.results.length === 0, "Expected an empty results array.");

  console.log("PASS: No matching results");
}

async function testDefaultTopK(): Promise<void> {
  console.log("\nTest: Default top-K");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "default-top-k",
    });

    const versionId = await fixtures.createVersion({ documentId });

    for (let index = 0; index < 7; index += 1) {
      await fixtures.createChunk({
        versionId,
        chunkIndex: index,
        content: `Information ${fixtures.searchKeyword} item ${index}.`,
      });
    }

    const result = await createService().search({
      tenantId,
      query: fixtures.searchKeyword,
    });

    assert(
      result.totalResults === 5,
      "Default topK should return at most five results.",
    );

    console.log("PASS: Default top-K");
  } finally {
    await fixtures.cleanup();
  }
}

async function testCustomTopK(): Promise<void> {
  console.log("\nTest: Custom top-K");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "custom-top-k",
    });

    const versionId = await fixtures.createVersion({ documentId });

    for (let index = 0; index < 6; index += 1) {
      await fixtures.createChunk({
        versionId,
        chunkIndex: index,
        content: `Information ${fixtures.searchKeyword} item ${index}.`,
      });
    }

    const result = await createService().search({
      tenantId,
      query: fixtures.searchKeyword,
      topK: 2,
    });

    assert(
      result.totalResults === 2,
      "Custom topK should return exactly two results.",
    );

    console.log("PASS: Custom top-K");
  } finally {
    await fixtures.cleanup();
  }
}

async function testInactiveDocument(): Promise<void> {
  console.log("\nTest: Inactive document filtering");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "inactive-document",
      status: "inactive",
    });

    const versionId = await fixtures.createVersion({ documentId });

    await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: `Information ${fixtures.searchKeyword} in inactive document.`,
    });

    const result = await createService().search({
      tenantId,
      query: fixtures.searchKeyword,
    });

    assert(
      result.totalResults === 0,
      "Inactive document must not appear in results.",
    );

    console.log("PASS: Inactive document filtering");
  } finally {
    await fixtures.cleanup();
  }
}

async function testCurrentVersionOnly(): Promise<void> {
  console.log("\nTest: Current version filtering");

  const tenantId = await getTestTenantId();
  const fixtures = new FtsSearchFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "current-version",
    });

    const oldVersionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      setAsCurrent: false,
    });

    const currentVersionId = await fixtures.createVersion({
      documentId,
      versionNumber: 2,
      setAsCurrent: true,
    });

    await fixtures.createChunk({
      versionId: oldVersionId,
      chunkIndex: 0,
      content: `Information ${fixtures.searchKeyword} from old version.`,
    });

    await fixtures.createChunk({
      versionId: currentVersionId,
      chunkIndex: 0,
      content: "Shipping information from current version.",
    });

    const result = await createService().search({
      tenantId,
      query: fixtures.searchKeyword,
    });

    assert(
      result.totalResults === 0,
      "Old version content must not appear in search results.",
    );

    console.log("PASS: Current version filtering");
  } finally {
    await fixtures.cleanup();
  }
}

async function testUnknownTenant(): Promise<void> {
  console.log("\nTest: Unknown tenant isolation");

  const result = await createService().search({
    tenantId: randomUUID(),
    query: `missing${randomUUID().replaceAll("-", "")}`,
  });

  assert(
    result.totalResults === 0,
    "Unknown tenant must not retrieve any documents.",
  );

  console.log("PASS: Unknown tenant isolation");
}

async function testServiceValidation(): Promise<void> {
  console.log("\nTest: Service input validation");

  const service = createService();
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
        query: "a".repeat(501),
      }),
    "500 characters",
  );

  console.log("PASS: Service input validation");
}

async function testTopKValidation(): Promise<void> {
  console.log("\nTest: Top-K validation");

  const service = createService();

  const baseInput: FtsSearchInput = {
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

  console.log("PASS: Top-K validation");
}

async function runFtsSearchTests(): Promise<void> {
  try {
    console.log("\n=== FTS Search Service Tests ===");

    await testServiceValidation();
    await testTopKValidation();

    console.log("\n=== FTS Search Repository Integration Tests ===");

    await testKeywordMatching();
    await testEnglishStemming();
    await testRelevanceRanking();
    await testNoMatchingResults();
    await testDefaultTopK();
    await testCustomTopK();
    await testInactiveDocument();
    await testCurrentVersionOnly();
    await testUnknownTenant();

    console.log("\nALL FTS SEARCH TESTS PASSED");
  } finally {
    await pool.end();
  }
}

await runFtsSearchTests();
