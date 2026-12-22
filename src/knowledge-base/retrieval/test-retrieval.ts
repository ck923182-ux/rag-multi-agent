import { randomUUID } from "node:crypto";

import { pool } from "../../database/postgres.js";

import { embeddingModelInfo } from "../embeddings/embedding.config.js";

import type {
  EmbeddingResult,
  EmbeddingModelInfo,
} from "../embeddings/embedding.types.js";

import type { EmbeddingService } from "../embeddings/embedding.service.js";

import { RetrievalRepository } from "./retrieval-repository.js";

import { RetrievalService } from "./retrieval.service.js";

import { ContextAssembler } from "./context-assembler.js";

import type {
  RetrievalInput,
  RetrievalResult,
  RetrievedChunk,
} from "./retrieval.types.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "retrieval-test";

interface RetrievalFixture {
  documentIds: string[];
  versionIds: string[];
  chunkIds: string[];
}

interface CreateDocumentInput {
  title: string;
  status?: string;
  sourceType?: string;
  sourceUrl?: string | null;
}

interface CreateVersionInput {
  documentId: string;
  versionNumber: number;
  contentHash: string;
  setAsCurrent?: boolean;
}

interface CreateChunkInput {
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount?: number | null;
}

interface CreateEmbeddingInput {
  documentId: string;
  versionId: string;
  chunkId: string;
  vector: number[];
}

interface MockEmbedder {
  calls: number;
  shouldFail: boolean;
  result: EmbeddingResult;

  embedQuery(texts: string[]): Promise<EmbeddingResult>;
}

function createMockEmbedder(
  overrides?: Partial<EmbeddingResult>,
): MockEmbedder {
  return {
    calls: 0,
    shouldFail: false,

    result: {
      embeddings: [
        Array.from({ length: embeddingModelInfo.dimensions }, () => 0.1),
      ],
      modelInfo: embeddingModelInfo,
      ...overrides,
    },

    async embedQuery(texts: string[]): Promise<EmbeddingResult> {
      this.calls += texts.length;

      if (this.shouldFail) {
        throw new Error("Mock embedding provider failure.");
      }

      return this.result;
    },
  };
}

function createMockService(
  embedder: MockEmbedder,
  repository = {
    calls: 0,
    lastInput: undefined as
      | {
          tenantId: string;
          queryEmbedding: number[];
          modelInfo: EmbeddingModelInfo;
          topK: number;
        }
      | undefined,

    async retrieveChunks(input: {
      tenantId: string;
      queryEmbedding: number[];
      modelInfo: EmbeddingModelInfo;
      topK: number;
    }): Promise<RetrievedChunk[]> {
      this.calls += 1;
      this.lastInput = input;
      return [];
    },
  },
) {
  return {
    service: new RetrievalService(
      repository,
      embedder as Pick<EmbeddingService, "embedQuery">,
      embeddingModelInfo,
    ),
    repository,
  };
}

function createTestRetrievalResult(
  chunks: RetrievedChunk[] = [],
): RetrievalResult {
  return {
    query: "test retrieval query",
    tenantId: randomUUID(),
    modelInfo: embeddingModelInfo,
    totalResults: chunks.length,
    chunks,
  };
}

function createTestChunk(
  overrides: Partial<RetrievedChunk> = {},
): RetrievedChunk {
  return {
    chunkId: randomUUID(),
    documentId: randomUUID(),
    versionId: randomUUID(),
    chunkIndex: 0,
    content: "Test knowledge base content.",
    tokenCount: 10,
    distance: 0.1,
    similarity: 0.9,
    source: {
      documentTitle: "Test document",
      sourceType: "test",
      sourceUrl: "https://example.com/test",
    },
    ...overrides,
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function expectError(
  operation: () => Promise<unknown> | unknown,
  expectedMessage: string,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (!message.includes(expectedMessage)) {
      throw new Error(
        `Expected error containing "${expectedMessage}", received "${message}".`,
      );
    }

    return;
  }

  throw new Error(
    `Expected error containing "${expectedMessage}", but no error was thrown.`,
  );
}

class RetrievalTestFixtures {
  readonly tenantId: string;
  readonly fixture: RetrievalFixture = {
    documentIds: [],
    versionIds: [],
    chunkIds: [],
  };

  readonly prefix = `${TEST_PREFIX}-${randomUUID()}`;

  constructor(tenantId: string) {
    this.tenantId = tenantId;
  }

  async createDocument(input: CreateDocumentInput): Promise<string> {
    const documentId = randomUUID();

    await pool.query(
      `
      INSERT INTO kb_documents (
        id,
        tenant_id,
        title,
        source_type,
        source_url,
        status
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [
        documentId,
        this.tenantId,
        `${this.prefix}-${input.title}`,
        input.sourceType ?? "test",
        input.sourceUrl ?? null,
        input.status ?? "active",
      ],
    );

    this.fixture.documentIds.push(documentId);

    return documentId;
  }

  async createVersion(input: CreateVersionInput): Promise<string> {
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
      [versionId, input.documentId, input.versionNumber, input.contentHash],
    );

    this.fixture.versionIds.push(versionId);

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

  async createChunk(input: CreateChunkInput): Promise<string> {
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
      [
        chunkId,
        input.versionId,
        input.chunkIndex,
        input.content,
        input.tokenCount ?? null,
      ],
    );

    this.fixture.chunkIds.push(chunkId);

    return chunkId;
  }

  async createEmbedding(input: CreateEmbeddingInput): Promise<void> {
    if (
      input.vector.length !== embeddingModelInfo.dimensions ||
      !input.vector.every(Number.isFinite)
    ) {
      throw new Error("Invalid test embedding vector.");
    }

    const vector = `[${input.vector.join(",")}]`;

    await pool.query(
      `
      INSERT INTO kb_chunk_embeddings (
        tenant_id,
        document_id,
        version_id,
        chunk_id,
        provider,
        model,
        dimensions,
        embedding
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::VECTOR(384))
      `,
      [
        this.tenantId,
        input.documentId,
        input.versionId,
        input.chunkId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
        embeddingModelInfo.dimensions,
        vector,
      ],
    );
  }

  async cleanup(): Promise<void> {
    if (this.fixture.documentIds.length === 0) {
      return;
    }

    await pool.query(
      `
      DELETE FROM kb_documents
      WHERE tenant_id = $1
        AND id = ANY($2::UUID[])
        AND title LIKE $3
      `,
      [this.tenantId, this.fixture.documentIds, `${this.prefix}-%`],
    );
  }
}

function testContextFormatting(): void {
  console.log("\nTest 8: Context formatting");

  const assembler = new ContextAssembler();

  const chunk = createTestChunk({
    content: "PostgreSQL supports vector similarity search.",
    chunkIndex: 2,
  });

  const result = assembler.assemble({
    retrieval: createTestRetrievalResult([chunk]),
  });

  assert(
    result.context.includes("PostgreSQL supports vector similarity search."),
    "Expected context to include chunk content.",
  );

  assert(
    result.context.includes("Document: Test document"),
    "Expected document title in context.",
  );

  assert(
    result.context.includes("Chunk Index: 2"),
    "Expected chunk index in context.",
  );

  assert(result.totalSources === 1, "Expected one source.");
  assert(
    result.sources[0]?.chunkId === chunk.chunkId,
    "Source attribution mismatch.",
  );

  console.log("PASS: Context formatting");
}

function testContextEmptyResults(): void {
  console.log("\nTest 9: Context assembler empty results");

  const assembler = new ContextAssembler();

  const result = assembler.assemble({
    retrieval: createTestRetrievalResult(),
  });

  assert(result.context === "", "Expected empty context.");
  assert(result.totalSources === 0, "Expected zero sources.");
  assert(result.sources.length === 0, "Expected empty source list.");
  assert(result.truncated === false, "Expected no truncation.");

  console.log("PASS: Empty retrieval results");
}

function testContextTruncation(): void {
  console.log("\nTest 10: Context assembler truncation");

  const assembler = new ContextAssembler();

  const chunks = [
    createTestChunk({
      chunkIndex: 0,
      content: "First document content.",
    }),
    createTestChunk({
      chunkIndex: 1,
      content: "Second document content.",
    }),
  ];

  const fullResult = assembler.assemble({
    retrieval: createTestRetrievalResult(chunks),
  });

  const firstSectionLength = assembler.assemble({
    retrieval: createTestRetrievalResult([chunks[0]!]),
  }).context.length;

  const result = assembler.assemble({
    retrieval: createTestRetrievalResult(chunks),
    maxContextCharacters: firstSectionLength,
  });

  assert(
    result.context.length <= firstSectionLength,
    "Context exceeded the configured character limit.",
  );

  assert(result.totalSources === 1, "Expected only the first source.");
  assert(result.truncated, "Expected truncated to be true.");

  assert(
    fullResult.totalSources === 2,
    "Expected both sources without truncation.",
  );

  console.log("PASS: Context truncation");
}

async function testContextValidation(): Promise<void> {
  console.log("\nTest 11: Context assembler validation");

  const assembler = new ContextAssembler();
  const retrieval = createTestRetrievalResult();

  await expectError(
    () =>
      assembler.assemble({
        retrieval: {
          ...retrieval,
          query: "   ",
        },
      }),
    "Retrieval query cannot be empty.",
  );

  await expectError(
    () =>
      assembler.assemble({
        retrieval: {
          ...retrieval,
          tenantId: "   ",
        },
      }),
    "Tenant ID is required.",
  );

  for (const maxCharacters of [0, -1, 1.5]) {
    await expectError(
      () =>
        assembler.assemble({
          retrieval,
          maxContextCharacters: maxCharacters,
        }),
      "maxContextCharacters must be a positive integer.",
    );
  }

  console.log("PASS: Context validation");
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


async function testRepositoryRelevantChunks(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "relevant-chunks",
    });

    const versionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
    });

    const firstChunkId = await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: "PostgreSQL supports vector similarity search.",
      tokenCount: 8,
    });

    const secondChunkId = await fixtures.createChunk({
      versionId,
      chunkIndex: 1,
      content: "Redis provides in-memory data structures.",
      tokenCount: 7,
    });

    const queryVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 0 ? 1 : 0),
    );

    const lessRelevantVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 1 ? 1 : 0),
    );

    await fixtures.createEmbedding({
      documentId,
      versionId,
      chunkId: firstChunkId,
      vector: queryVector,
    });

    await fixtures.createEmbedding({
      documentId,
      versionId,
      chunkId: secondChunkId,
      vector: lessRelevantVector,
    });

    const repository = new RetrievalRepository();

    const results = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    const fixtureResults = results.filter(
      (result) => result.documentId === documentId,
    );

    assert(
      fixtureResults.length === 2,
      `Expected 2 fixture chunks, received ${fixtureResults.length}.`,
    );

    const firstResult = fixtureResults[0];
    const secondResult = fixtureResults[1];

    assert(
      firstResult?.chunkId === firstChunkId,
      "The most relevant chunk should rank first.",
    );

    assert(
      firstResult.similarity > (secondResult?.similarity ?? 0),
      "The first chunk should have higher similarity.",
    );

    console.log("PASS: Repository relevant chunks retrieval");
  } finally {
    await fixtures.cleanup();
  }
}



async function testRepositoryTopKLimit(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "top-k-limit",
    });

    const versionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
    });

    const queryVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 0 ? 1 : 0),
    );

    for (let index = 0; index < 3; index += 1) {
      const chunkId = await fixtures.createChunk({
        versionId,
        chunkIndex: index,
        content: `Top-K test chunk ${index}.`,
        tokenCount: 5,
      });

      const vector = Array.from(
        { length: embeddingModelInfo.dimensions },
        (_, vectorIndex) => (vectorIndex === index ? 1 : 0),
      );

      await fixtures.createEmbedding({
        documentId,
        versionId,
        chunkId,
        vector,
      });
    }

    const repository = new RetrievalRepository();

    const results = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 2,
    });

    assert(
      results.length <= 2,
      `Repository exceeded top-K limit: received ${results.length}.`,
    );

    const fixtureResults = results.filter(
      (result) => result.documentId === documentId,
    );

    assert(
      fixtureResults.length === 2,
      `Expected 2 fixture results, received ${fixtureResults.length}.`,
    );

    console.log("PASS: Repository top-K limit");
  } finally {
    await fixtures.cleanup();
  }
}



async function testRepositoryCosineOrdering(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "cosine-ordering",
    });

    const versionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
    });

    const dimension = embeddingModelInfo.dimensions;

    const queryVector = Array.from(
      { length: dimension },
      (_, index) => (index === 0 ? 1 : 0),
    );

    const vectors = [
      {
        name: "closest",
        values: queryVector,
        expectedSimilarity: 1,
      },
      {
        name: "middle",
        values: Array.from({ length: dimension }, (_, index) => {
          if (index === 0) return 0.8;
          if (index === 1) return 0.6;
          return 0;
        }),
        expectedSimilarity: 0.8,
      },
      {
        name: "farthest",
        values: Array.from(
          { length: dimension },
          (_, index) => (index === 1 ? 1 : 0),
        ),
        expectedSimilarity: 0,
      },
    ];

    const chunkIds: string[] = [];

    for (const [index, item] of vectors.entries()) {
      const chunkId = await fixtures.createChunk({
        versionId,
        chunkIndex: index,
        content: `Cosine ordering ${item.name}.`,
        tokenCount: 5,
      });

      chunkIds.push(chunkId);

      await fixtures.createEmbedding({
        documentId,
        versionId,
        chunkId,
        vector: item.values,
      });
    }

    const repository = new RetrievalRepository();

    const results = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    const fixtureResults = results.filter(
      (result) => result.documentId === documentId,
    );

    assert(
      fixtureResults.length === 3,
      `Expected 3 fixture results, received ${fixtureResults.length}.`,
    );

    for (let index = 0; index < chunkIds.length; index += 1) {
      assert(
        fixtureResults[index]?.chunkId === chunkIds[index],
        `Incorrect cosine ranking at position ${index + 1}.`,
      );

      const expected = vectors[index]?.expectedSimilarity;

      assert(
        expected !== undefined &&
          Math.abs(
            (fixtureResults[index]?.similarity ?? -1) - expected,
          ) < 0.0001,
        `Unexpected similarity at position ${index + 1}.`,
      );
    }

    console.log("PASS: Repository cosine distance ordering");
  } finally {
    await fixtures.cleanup();
  }
}



async function testRepositoryInactiveDocument(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "inactive-document",
      status: "inactive",
    });

    const versionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
    });

    const chunkId = await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: "This inactive document must not be retrieved.",
      tokenCount: 9,
    });

    const queryVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 0 ? 1 : 0),
    );

    await fixtures.createEmbedding({
      documentId,
      versionId,
      chunkId,
      vector: queryVector,
    });

    const repository = new RetrievalRepository();

    const results = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    assert(
      !results.some((result) => result.documentId === documentId),
      "Inactive document must not appear in retrieval results.",
    );

    console.log("PASS: Repository inactive document filtering");
  } finally {
    await fixtures.cleanup();
  }
}



async function testRepositoryCurrentVersionOnly(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "current-version-only",
    });

    const oldVersionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
      setAsCurrent: false,
    });

    const currentVersionId = await fixtures.createVersion({
      documentId,
      versionNumber: 2,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
      setAsCurrent: true,
    });

    const oldChunkId = await fixtures.createChunk({
      versionId: oldVersionId,
      chunkIndex: 0,
      content: "This is outdated knowledge.",
      tokenCount: 5,
    });

    const currentChunkId = await fixtures.createChunk({
      versionId: currentVersionId,
      chunkIndex: 0,
      content: "This is current knowledge.",
      tokenCount: 5,
    });

    const queryVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 0 ? 1 : 0),
    );

    await fixtures.createEmbedding({
      documentId,
      versionId: oldVersionId,
      chunkId: oldChunkId,
      vector: queryVector,
    });

    await fixtures.createEmbedding({
      documentId,
      versionId: currentVersionId,
      chunkId: currentChunkId,
      vector: queryVector,
    });

    const repository = new RetrievalRepository();

    const results = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    const fixtureResults = results.filter(
      (result) => result.documentId === documentId,
    );

    assert(
      fixtureResults.some((result) => result.chunkId === currentChunkId),
      "Current version chunk should be retrieved.",
    );

    assert(
      !fixtureResults.some((result) => result.chunkId === oldChunkId),
      "Outdated version chunk must not be retrieved.",
    );

    console.log("PASS: Repository current version filtering");
  } finally {
    await fixtures.cleanup();
  }
}



async function testRepositoryMissingEmbeddings(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "missing-embeddings",
    });

    const versionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
    });

    const embeddedChunkId = await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: "This chunk has an embedding.",
      tokenCount: 6,
    });

    const missingEmbeddingChunkId = await fixtures.createChunk({
      versionId,
      chunkIndex: 1,
      content: "This chunk has no embedding.",
      tokenCount: 7,
    });

    const queryVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 0 ? 1 : 0),
    );

    await fixtures.createEmbedding({
      documentId,
      versionId,
      chunkId: embeddedChunkId,
      vector: queryVector,
    });

    const repository = new RetrievalRepository();

    const results = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    const fixtureResults = results.filter(
      (result) => result.documentId === documentId,
    );

    assert(
      fixtureResults.length === 1,
      `Expected 1 fixture result, received ${fixtureResults.length}.`,
    );

    assert(
      fixtureResults[0]?.chunkId === embeddedChunkId,
      "Only the chunk with an embedding should be retrieved.",
    );

    assert(
      !fixtureResults.some(
        (result) => result.chunkId === missingEmbeddingChunkId,
      ),
      "Chunk without an embedding must not be retrieved.",
    );

    console.log("PASS: Repository missing embeddings filtering");
  } finally {
    await fixtures.cleanup();
  }
}



async function testRepositoryUnknownTenant(): Promise<void> {
  const tenantId = await getTestTenantId();
  const fixtures = new RetrievalTestFixtures(tenantId);

  try {
    const documentId = await fixtures.createDocument({
      title: "tenant-isolation",
    });

    const versionId = await fixtures.createVersion({
      documentId,
      versionNumber: 1,
      contentHash: randomUUID().replaceAll("-", "").slice(0, 64),
    });

    const chunkId = await fixtures.createChunk({
      versionId,
      chunkIndex: 0,
      content: "Tenant isolation test document.",
      tokenCount: 5,
    });

    const queryVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      (_, index) => (index === 0 ? 1 : 0),
    );

    await fixtures.createEmbedding({
      documentId,
      versionId,
      chunkId,
      vector: queryVector,
    });

    const repository = new RetrievalRepository();

    const ownerResults = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    assert(
      ownerResults.some((result) => result.documentId === documentId),
      "The owning tenant should retrieve its own document.",
    );

    const unknownTenantId = randomUUID();

    const unauthorizedResults = await repository.retrieveChunks({
      tenantId: unknownTenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    assert(
      unauthorizedResults.length === 0,
      `Expected 0 results for unknown tenant, received ${unauthorizedResults.length}.`,
    );

    console.log("PASS: Repository tenant-scoped retrieval isolation");
  } finally {
    await fixtures.cleanup();
  }
}


async function testRepositoryInvalidDimensions(): Promise<void> {
  const tenantId = await getTestTenantId();

  const invalidVector = Array.from(
    { length: embeddingModelInfo.dimensions - 1 },
    () => 0.1,
  );

  const repository = new RetrievalRepository();

  await expectError(
    () =>
      repository.retrieveChunks({
        tenantId,
        queryEmbedding: invalidVector,
        modelInfo: embeddingModelInfo,
        topK: 5,
      }),
    "Query embedding dimensions do not match",
  );

  console.log("PASS: Repository invalid embedding dimensions");
}

async function testServiceTopKValidation(): Promise<void> {
  const embedder = createMockEmbedder();
  const { service, repository } = createMockService(embedder);

  for (const topK of [0, -1, 101, 1.5]) {
    await expectError(
      () =>
        service.retrieve({
          tenantId: randomUUID(),
          query: "test query",
          topK,
        }),
      "topK must be an integer",
    );
  }

  assert(embedder.calls === 0, "Invalid topK called embedder.");
  assert(repository.calls === 0, "Invalid topK called repository.");

  console.log("PASS: Service top-K validation");
}

async function testServiceModelMismatch(): Promise<void> {
  const embedder = createMockEmbedder({
    modelInfo: {
      ...embeddingModelInfo,
      model: "different-model",
    },
  });

  const { service, repository } = createMockService(embedder);

  await expectError(
    () =>
      service.retrieve({
        tenantId: randomUUID(),
        query: "test query",
      }),
    "does not match the configured retrieval model",
  );

  assert(repository.calls === 0, "Repository called after model mismatch.");

  console.log("PASS: Service model mismatch");
}

async function testServiceInvalidEmbedding(): Promise<void> {
  const embedder = createMockEmbedder({
    embeddings: [
      Array.from({ length: embeddingModelInfo.dimensions - 1 }, () => 0.1),
    ],
  });

  const { service, repository } = createMockService(embedder);

  await expectError(
    () =>
      service.retrieve({
        tenantId: randomUUID(),
        query: "test query",
      }),
    "invalid dimensions or numeric values",
  );

  assert(repository.calls === 0, "Repository called with invalid embedding.");

  console.log("PASS: Service invalid embedding");
}

async function testServiceEmbeddingFailure(): Promise<void> {
  const embedder = createMockEmbedder();
  embedder.shouldFail = true;

  const { service, repository } = createMockService(embedder);

  await expectError(
    () =>
      service.retrieve({
        tenantId: randomUUID(),
        query: "test query",
      }),
    "Mock embedding provider failure",
  );

  assert(repository.calls === 0, "Repository called after embedding failure.");

  console.log("PASS: Service embedding failure");
}



async function testServiceDefaultTopK(): Promise<void> {
  const embedder = createMockEmbedder();
  const { service, repository } = createMockService(embedder);

  await service.retrieve({
    tenantId: randomUUID(),
    query: "test query",
  });

  assert(repository.lastInput?.topK === 5, "Default topK should be 5.");

  assert(embedder.calls === 1, "Query embedder should be called exactly once.");

  console.log("PASS: Service default top-K");
}

async function testServiceCustomTopK(): Promise<void> {
  const embedder = createMockEmbedder();
  const { service, repository } = createMockService(embedder);

  await service.retrieve({
    tenantId: randomUUID(),
    query: "test query",
    topK: 10,
  });

  assert(
    repository.lastInput?.topK === 10,
    "Custom topK should be passed to the repository.",
  );

  console.log("PASS: Service custom top-K");
}

async function testServiceInputValidation(): Promise<void> {
  const embedder = createMockEmbedder();
  const { service, repository } = createMockService(embedder);

  await expectError(
    () =>
      service.retrieve({
        tenantId: "",
        query: "test query",
      }),
    "Tenant ID is required",
  );

  await expectError(
    () =>
      service.retrieve({
        tenantId: randomUUID(),
        query: "   ",
      }),
    "Query cannot be empty",
  );

  assert(
    embedder.calls === 0,
    "Embedder must not be called for invalid input.",
  );

  assert(
    repository.calls === 0,
    "Repository must not be called for invalid input.",
  );

  console.log("PASS: Service input validation");
}

async function runRetrievalTests(): Promise<void> {
  try {
    console.log("\n=== Retrieval Service Tests ===");

    await testServiceDefaultTopK();
    await testServiceCustomTopK();
    await testServiceInputValidation();
    await testServiceTopKValidation();
    await testServiceModelMismatch();
    await testServiceInvalidEmbedding();
    await testServiceEmbeddingFailure();

    console.log("\n=== Context Assembler Tests ===");

    testContextFormatting();
    testContextEmptyResults();
    testContextTruncation();
    testContextValidation();

    console.log("\n=== Repository Integration Tests ===");

    await testRepositoryRelevantChunks();
    await testRepositoryTopKLimit();
    await testRepositoryCosineOrdering();
    await testRepositoryInactiveDocument();
    await testRepositoryCurrentVersionOnly();
    await testRepositoryMissingEmbeddings();
    await testRepositoryUnknownTenant();
    await testRepositoryInvalidDimensions();

    console.log("\nAll retrieval tests completed successfully.");
  } finally {
    await pool.end();
  }
}

await runRetrievalTests();