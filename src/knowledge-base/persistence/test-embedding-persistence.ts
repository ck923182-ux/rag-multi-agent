import { randomUUID } from "node:crypto";
import { pool } from "../../database/postgres.js";
import { EmbeddingPersistenceService } from "./embedding-persistence.service.js";
import { EmbeddingRepository } from "./embedding-repository.js";
import { embeddingModelInfo } from "../embeddings/embedding.config.js";
import type { EmbeddingResult } from "../embeddings/embedding.types.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "embedding-persistence-test";

interface TestFixture {
  documentId: string;
  versionId: string;
  chunkIds: string[];
}

interface MockEmbedder {
  calls: number;
  embedDocuments(texts: string[]): Promise<EmbeddingResult>;
}

function createMockEmbedder(): MockEmbedder {
  return {
    calls: 0,

    async embedDocuments(texts: string[]): Promise<EmbeddingResult> {
      this.calls += texts.length;

      return {
        embeddings: texts.map(() =>
          Array.from({ length: embeddingModelInfo.dimensions }, () => 0.1),
        ),
        modelInfo: embeddingModelInfo,
      };
    },
  };
}

function createEmbeddingBarrier(parties: number): {
  wait: () => Promise<void>;
} {
  let arrivals = 0;
  let release!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  return {
    async wait(): Promise<void> {
      arrivals += 1;

      if (arrivals === parties) {
        release();
      }

      await gate;
    },
  };
}

function createBarrierMockEmbedder(
  barrier: { wait: () => Promise<void> },
): MockEmbedder {
  return {
    calls: 0,

    async embedDocuments(texts: string[]): Promise<EmbeddingResult> {
      this.calls += texts.length;

      // Both workers must reach this point before either continues.
      await barrier.wait();

      return {
        embeddings: texts.map(() =>
          Array.from(
            { length: embeddingModelInfo.dimensions },
            () => 0.1,
          ),
        ),
        modelInfo: embeddingModelInfo,
      };
    },
  };
}

async function findTestTenant(): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `
      SELECT id
      FROM tenants
      WHERE slug = $1
      LIMIT 1
    `,
    [TEST_TENANT_SLUG],
  );

  const tenant = result.rows[0];

  if (!tenant) {
    throw new Error(`Test tenant not found: ${TEST_TENANT_SLUG}`);
  }

  return tenant.id;
}

async function createTestFixture(
  tenantId: string,
  chunkCount = 3,
): Promise<TestFixture> {
  const client = await pool.connect();
  const documentId = randomUUID();
  const versionId = randomUUID();
  const chunkIds = Array.from({ length: chunkCount }, () => randomUUID());

  try {
    await client.query("BEGIN");

    await client.query(
      `
        INSERT INTO kb_documents (
          id, tenant_id, title, source_type, status
        )
        VALUES ($1, $2, $3, $4, $5)
      `,
      [
        documentId,
        tenantId,
        `${TEST_PREFIX}-${randomUUID()}`,
        "test",
        "active",
      ],
    );

    await client.query(
      `
        INSERT INTO kb_document_versions (
          id, document_id, version_number, content_hash, status
        )
        VALUES ($1, $2, $3, $4, $5)
      `,
      [versionId, documentId, 1, randomUUID().replaceAll("-", ""), "pending"],
    );

    for (let index = 0; index < chunkCount; index++) {
      const chunkId = chunkIds[index];

      if (!chunkId) {
        throw new Error(`Missing fixture chunk ID at index ${index}`);
      }

      await client.query(
        `
          INSERT INTO kb_chunks (
            id, version_id, chunk_index, content, token_count
          )
          VALUES ($1, $2, $3, $4, $5)
        `,
        [
          chunkId,
          versionId,
          index,
          `Test embedding persistence chunk ${index + 1}.`,
          10,
        ],
      );
    }

    await client.query("COMMIT");

    return { documentId, versionId, chunkIds };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function cleanupTestFixtures(
  tenantId: string,
  documentIds: string[],
): Promise<void> {
  if (documentIds.length === 0) {
    return;
  }

  await pool.query(
    `
      DELETE FROM kb_documents
      WHERE tenant_id = $1
        AND id = ANY($2::uuid[])
        AND title LIKE $3
    `,
    [tenantId, documentIds, `${TEST_PREFIX}-%`],
  );
}
function createTestService(mockEmbedder: MockEmbedder) {
  return new EmbeddingPersistenceService(
    new EmbeddingRepository(),
    mockEmbedder,
  );
}

async function testFirstTimePersistence(tenantId: string): Promise<void> {
  console.log("\nTest 1: First-time persistence");

  let fixture: TestFixture | undefined;

  try {
    fixture = await createTestFixture(tenantId, 3);
    const chunkResult = await pool.query<{ count: string }>(
      `
    SELECT COUNT(*)::text AS count
    FROM kb_chunks
    WHERE version_id = $1
  `,
      [fixture.versionId],
    );

    const actualChunkCount = Number(chunkResult.rows[0]?.count ?? 0);

    if (actualChunkCount !== 3) {
      throw new Error(`Expected 3 database chunks, found ${actualChunkCount}.`);
    }

    console.log(`Verified ${actualChunkCount} chunks in PostgreSQL.`);

    const mockEmbedder = createMockEmbedder();
    const service = createTestService(mockEmbedder);

    const result = await service.persistDocumentEmbeddings({
      tenantId,
      documentId: fixture.documentId,
      versionId: fixture.versionId,
    });

    if (result.inserted !== 3) {
      throw new Error(
        `Expected 3 inserted embeddings, received ${result.inserted}.`,
      );
    }

    if (result.skipped !== 0) {
      throw new Error(
        `Expected 0 skipped embeddings, received ${result.skipped}.`,
      );
    }

    if (mockEmbedder.calls !== 3) {
      throw new Error(
        `Expected 3 embedding calls, received ${mockEmbedder.calls}.`,
      );
    }

    const databaseResult = await pool.query<{ count: string }>(
      `
        SELECT COUNT(*)::text AS count
        FROM kb_chunk_embeddings
        WHERE tenant_id = $1
          AND document_id = $2
          AND version_id = $3
          AND provider = $4
          AND model = $5
      `,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
      ],
    );

    const storedCount = Number(databaseResult.rows[0]?.count ?? 0);

    if (storedCount !== 3) {
      throw new Error(`Expected 3 stored embeddings, found ${storedCount}.`);
    }

    console.log("PASS: First-time persistence");
    console.log({
      chunks: fixture.chunkIds.length,
      embeddingCalls: mockEmbedder.calls,
      inserted: result.inserted,
      skipped: result.skipped,
      stored: storedCount,
    });
  } finally {
    if (fixture) {
      await cleanupTestFixtures(tenantId, [fixture.documentId]);
    }
  }
}

async function testRepeatPersistence(tenantId: string): Promise<void> {
  console.log("\nTest 2: Repeat persistence / idempotency");

  let fixture: TestFixture | undefined;

  try {
    fixture = await createTestFixture(tenantId, 3);

    // First persistence: insert three embeddings.
    const firstMock = createMockEmbedder();
    const firstService = createTestService(firstMock);

    const firstResult = await firstService.persistDocumentEmbeddings({
      tenantId,
      documentId: fixture.documentId,
      versionId: fixture.versionId,
    });

    if (firstResult.inserted !== 3) {
      throw new Error(
        `Initial persistence expected 3 inserts, received ${firstResult.inserted}.`,
      );
    }

    // Second persistence: same document and version.
    const secondMock = createMockEmbedder();
    const secondService = createTestService(secondMock);

    const secondResult = await secondService.persistDocumentEmbeddings({
      tenantId,
      documentId: fixture.documentId,
      versionId: fixture.versionId,
    });

    if (secondResult.inserted !== 0) {
      throw new Error(
        `Expected 0 new inserts, received ${secondResult.inserted}.`,
      );
    }

    if (secondResult.skipped !== 3) {
      throw new Error(
        `Expected 3 skipped embeddings, received ${secondResult.skipped}.`,
      );
    }

    if (secondMock.calls !== 0) {
      throw new Error(
        `Expected 0 embedding calls, received ${secondMock.calls}.`,
      );
    }

    const databaseResult = await pool.query<{ count: string }>(
      `
        SELECT COUNT(*)::text AS count
        FROM kb_chunk_embeddings
        WHERE tenant_id = $1
          AND document_id = $2
          AND version_id = $3
          AND provider = $4
          AND model = $5
      `,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
      ],
    );

    const storedCount = Number(databaseResult.rows[0]?.count ?? 0);

    if (storedCount !== 3) {
      throw new Error(`Expected 3 stored embeddings, found ${storedCount}.`);
    }

    console.log("PASS: Repeat persistence / idempotency");
    console.log({
      initialInserted: firstResult.inserted,
      secondInserted: secondResult.inserted,
      secondSkipped: secondResult.skipped,
      secondEmbeddingCalls: secondMock.calls,
      totalStored: storedCount,
    });
  } finally {
    if (fixture) {
      await cleanupTestFixtures(tenantId, [fixture.documentId]);
    }
  }
}

async function testPartialExistingEmbeddings(tenantId: string): Promise<void> {
  console.log("\nTest 3: Partial existing embeddings");

  let fixture: TestFixture | undefined;

  try {
    fixture = await createTestFixture(tenantId, 3);

    const existingChunkId = fixture.chunkIds[0];

    if (!existingChunkId) {
      throw new Error("First fixture chunk ID is missing.");
    }

    // Pre-insert an embedding for the first chunk only.
    const existingVector = Array.from(
      { length: embeddingModelInfo.dimensions },
      () => 0.1,
    );

    const vectorLiteral = `[${existingVector.join(",")}]`;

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
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)
      `,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        existingChunkId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
        embeddingModelInfo.dimensions,
        vectorLiteral,
      ],
    );

    const mockEmbedder = createMockEmbedder();
    const service = createTestService(mockEmbedder);

    const result = await service.persistDocumentEmbeddings({
      tenantId,
      documentId: fixture.documentId,
      versionId: fixture.versionId,
    });

    if (result.inserted !== 2) {
      throw new Error(
        `Expected 2 inserted embeddings, received ${result.inserted}.`,
      );
    }

    if (result.skipped !== 1) {
      throw new Error(
        `Expected 1 skipped embedding, received ${result.skipped}.`,
      );
    }

    if (mockEmbedder.calls !== 2) {
      throw new Error(
        `Expected 2 embedding calls, received ${mockEmbedder.calls}.`,
      );
    }

    const databaseResult = await pool.query<{ count: string }>(
      `
        SELECT COUNT(*)::text AS count
        FROM kb_chunk_embeddings
        WHERE tenant_id = $1
          AND document_id = $2
          AND version_id = $3
          AND provider = $4
          AND model = $5
      `,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
      ],
    );

    const storedCount = Number(databaseResult.rows[0]?.count ?? 0);

    if (storedCount !== 3) {
      throw new Error(`Expected 3 stored embeddings, found ${storedCount}.`);
    }

    console.log("PASS: Partial existing embeddings");
    console.log({
      chunks: fixture.chunkIds.length,
      preExisting: 1,
      embeddingCalls: mockEmbedder.calls,
      inserted: result.inserted,
      skipped: result.skipped,
      stored: storedCount,
    });
  } finally {
    if (fixture) {
      await cleanupTestFixtures(tenantId, [fixture.documentId]);
    }
  }
}

async function testCrossTenantIsolation(tenantId: string): Promise<void> {
  console.log("\nTest 4: Cross-tenant isolation");

  let fixture: TestFixture | undefined;

  try {
    // Create a document owned by the real test tenant.
    fixture = await createTestFixture(tenantId, 3);

    // Simulate an unauthorized tenant context.
    const unauthorizedTenantId = randomUUID();

    const mockEmbedder = createMockEmbedder();
    const service = createTestService(mockEmbedder);

    let persistenceRejected = false;

    try {
      await service.persistDocumentEmbeddings({
        tenantId: unauthorizedTenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      });
    } catch {
      persistenceRejected = true;
    }

    if (!persistenceRejected) {
      throw new Error(
        "Expected persistence to reject the unauthorized tenant.",
      );
    }

    if (mockEmbedder.calls !== 0) {
      throw new Error(
        `Expected 0 embedding calls, received ${mockEmbedder.calls}.`,
      );
    }

    const databaseResult = await pool.query<{ count: string }>(
      `
        SELECT COUNT(*)::text AS count
        FROM kb_chunk_embeddings
        WHERE tenant_id = $1
          AND document_id = $2
          AND version_id = $3
      `,
      [tenantId, fixture.documentId, fixture.versionId],
    );

    const storedCount = Number(databaseResult.rows[0]?.count ?? 0);

    if (storedCount !== 0) {
      throw new Error(`Expected 0 stored embeddings, found ${storedCount}.`);
    }

    console.log("PASS: Cross-tenant isolation");
    console.log({
      persistenceRejected,
      embeddingCalls: mockEmbedder.calls,
      stored: storedCount,
    });
  } finally {
    if (fixture) {
      await cleanupTestFixtures(tenantId, [fixture.documentId]);
    }
  }
}

async function testInvalidDocumentVersion(tenantId: string): Promise<void> {
  console.log("\nTest 5: Invalid document/version");

  let fixtureA: TestFixture | undefined;
  let fixtureB: TestFixture | undefined;

  try {
    fixtureA = await createTestFixture(tenantId, 3);
    fixtureB = await createTestFixture(tenantId, 3);

    const mockEmbedder = createMockEmbedder();
    const service = createTestService(mockEmbedder);

    const invalidCases = [
      {
        name: "Invalid document ID",
        documentId: randomUUID(),
        versionId: fixtureA.versionId,
      },
      {
        name: "Invalid version ID",
        documentId: fixtureA.documentId,
        versionId: randomUUID(),
      },
      {
        name: "Version belongs to another document",
        documentId: fixtureA.documentId,
        versionId: fixtureB.versionId,
      },
    ];

    const expectedError =
      "Document version does not belong to the requested tenant and document.";

    for (const testCase of invalidCases) {
      try {
        await service.persistDocumentEmbeddings({
          tenantId,
          documentId: testCase.documentId,
          versionId: testCase.versionId,
        });

        throw new Error(`${testCase.name}: expected request to be rejected.`);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== expectedError) {
          throw error;
        }
      }

      console.log(`PASS: ${testCase.name}`);
    }

    if (mockEmbedder.calls !== 0) {
      throw new Error(
        `Expected 0 embedding calls, received ${mockEmbedder.calls}.`,
      );
    }

    console.log("PASS: Invalid document/version");

    console.log({
      invalidCases: invalidCases.length,
      embeddingCalls: mockEmbedder.calls,
    });
  } finally {
    const documentIds = [fixtureA?.documentId, fixtureB?.documentId].filter(
      (id): id is string => id !== undefined,
    );

    await cleanupTestFixtures(tenantId, documentIds);
  }
}


async function testChunkSnapshotMismatch(
  tenantId: string,
): Promise<void> {
  console.log("\nTest 6: Chunk snapshot mismatch");

  let fixture: TestFixture | undefined;

  try {
    fixture = await createTestFixture(tenantId, 3);

    const baseEmbedder = createMockEmbedder();

    const mockEmbedder: MockEmbedder = {
      calls: 0,

      async embedDocuments(texts: string[]): Promise<EmbeddingResult> {
        // Simulate a chunk changing while embeddings are generated.
        await pool.query(
          `UPDATE kb_chunks
           SET content = $1
           WHERE id = $2`,
          ["Modified content during embedding generation.", fixture!.chunkIds[0]],
        );

        const result = await baseEmbedder.embedDocuments(texts);

        this.calls += texts.length;

        return result;
      },
    };

    const service = createTestService(mockEmbedder);

    let caughtError: unknown;

    try {
      await service.persistDocumentEmbeddings({
        tenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      });
    } catch (error) {
      caughtError = error;
    }

    const expectedError =
      "Chunk snapshot changed during embedding generation.";

    if (
      !(caughtError instanceof Error) ||
      caughtError.message !== expectedError
    ) {
      throw new Error(
        `Expected "${expectedError}", received: ${
          caughtError instanceof Error
            ? caughtError.message
            : String(caughtError)
        }`,
      );
    }

    const storedResult = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM kb_chunk_embeddings
       WHERE tenant_id = $1
         AND document_id = $2
         AND version_id = $3
         AND provider = $4
         AND model = $5`,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
      ],
    );

    const stored = storedResult.rows[0]?.count ?? 0;

    if (stored !== 0) {
      throw new Error(
        `Expected zero stored embeddings, but found ${stored}.`,
      );
    }

    if (mockEmbedder.calls !== 3) {
      throw new Error(
        `Expected 3 embedding calls, but received ${mockEmbedder.calls}.`,
      );
    }

    console.log("PASS: Chunk snapshot mismatch");

    console.log({
      chunks: 3,
      modifiedChunks: 1,
      embeddingCalls: mockEmbedder.calls,
      persistenceRejected: true,
      stored,
    });
  } finally {
    if (fixture) {
      await cleanupTestFixtures(tenantId, [fixture.documentId]);
    }
  }
}


async function testInvalidVectors(tenantId: string): Promise<void> {
  console.log("\nTest 7A: Invalid vector validation");

  const invalidCases = [
    {
      name: "Wrong dimensions",
      createVector: () =>
        Array.from(
          { length: embeddingModelInfo.dimensions - 1 },
          () => 0.1,
        ),
    },
    {
      name: "NaN value",
      createVector: () => {
        const vector = Array.from(
          { length: embeddingModelInfo.dimensions },
          () => 0.1,
        );
        vector[0] = Number.NaN;
        return vector;
      },
    },
    {
      name: "Infinity value",
      createVector: () => {
        const vector = Array.from(
          { length: embeddingModelInfo.dimensions },
          () => 0.1,
        );
        vector[0] = Number.POSITIVE_INFINITY;
        return vector;
      },
    },
  ];

  for (const testCase of invalidCases) {
    let fixture: TestFixture | undefined;

    try {
      fixture = await createTestFixture(tenantId, 3);

      const mockEmbedder: MockEmbedder = {
        calls: 0,

        async embedDocuments(texts: string[]): Promise<EmbeddingResult> {
          this.calls += texts.length;

          return {
            embeddings: texts.map((_, index) =>
              index === 0
                ? testCase.createVector()
                : Array.from(
                    { length: embeddingModelInfo.dimensions },
                    () => 0.1,
                  ),
            ),
            modelInfo: embeddingModelInfo,
          };
        },
      };

      const service = createTestService(mockEmbedder);

      let caughtError: unknown;

      try {
        await service.persistDocumentEmbeddings({
          tenantId,
          documentId: fixture.documentId,
          versionId: fixture.versionId,
        });
      } catch (error) {
        caughtError = error;
      }

      const firstChunkId = fixture.chunkIds[0];

      if (!firstChunkId) {
        throw new Error("First fixture chunk ID is missing.");
      }

      const expectedError =
        `Invalid embedding vector for chunk ${firstChunkId}.`;

      if (
        !(caughtError instanceof Error) ||
        caughtError.message !== expectedError
      ) {
        throw new Error(
          `Expected "${expectedError}", received: ${
            caughtError instanceof Error
              ? caughtError.message
              : String(caughtError)
          }`,
        );
      }

      if (mockEmbedder.calls !== 3) {
        throw new Error(
          `Expected 3 embedding calls, received ${mockEmbedder.calls}.`,
        );
      }

      const storedResult = await pool.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM kb_chunk_embeddings
         WHERE tenant_id = $1
           AND document_id = $2
           AND version_id = $3`,
        [tenantId, fixture.documentId, fixture.versionId],
      );

      const stored = storedResult.rows[0]?.count ?? 0;

      if (stored !== 0) {
        throw new Error(
          `Expected zero stored embeddings, found ${stored}.`,
        );
      }

      console.log(`PASS: ${testCase.name}`);
    } finally {
      if (fixture) {
        await cleanupTestFixtures(tenantId, [fixture.documentId]);
      }
    }
  }

  console.log("PASS: Invalid vector validation");
}

async function testTransactionRollback(tenantId: string): Promise<void> {
  console.log("\nTest 7B: Transaction rollback");

  let fixture: TestFixture | undefined;

  const suffix = randomUUID().replaceAll("-", "");
  const triggerName = `test_embedding_rollback_${suffix}`;
  const functionName = `test_embedding_rollback_fn_${suffix}`;

  let functionCreated = false;
  let triggerCreated = false;

  try {
    fixture = await createTestFixture(tenantId, 3);

    const secondChunkId = fixture.chunkIds[1];

    if (!secondChunkId) {
      throw new Error("Second fixture chunk ID is missing.");
    }

    // Create a test-only PostgreSQL trigger function.
    await pool.query(`
      CREATE FUNCTION public.${functionName}()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $rollback$
      BEGIN
        IF NEW.document_id = TG_ARGV[0]::uuid
           AND NEW.chunk_id = TG_ARGV[1]::uuid THEN
          RAISE EXCEPTION 'Forced rollback test failure';
        END IF;

        RETURN NEW;
      END;
      $rollback$;
    `);

    functionCreated = true;

    // Reject the second chunk's embedding insert only.
    await pool.query(`
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON public.kb_chunk_embeddings
      FOR EACH ROW
      EXECUTE FUNCTION public.${functionName}(
        '${fixture.documentId}',
        '${secondChunkId}'
      );
    `);

    triggerCreated = true;

    const mockEmbedder = createMockEmbedder();
    const service = createTestService(mockEmbedder);

    let caughtError: unknown;

    try {
      await service.persistDocumentEmbeddings({
        tenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      });
    } catch (error) {
      caughtError = error;
    }

    const expectedError = "Forced rollback test failure";

    if (
      !(caughtError instanceof Error) ||
      !caughtError.message.includes(expectedError)
    ) {
      throw new Error(
        `Expected database error "${expectedError}", received: ${
          caughtError instanceof Error
            ? caughtError.message
            : String(caughtError)
        }`,
      );
    }

    if (mockEmbedder.calls !== 3) {
      throw new Error(
        `Expected 3 embedding calls, received ${mockEmbedder.calls}.`,
      );
    }

    const storedResult = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM kb_chunk_embeddings
       WHERE tenant_id = $1
         AND document_id = $2
         AND version_id = $3
         AND provider = $4
         AND model = $5`,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
      ],
    );

    const stored = storedResult.rows[0]?.count ?? 0;

    if (stored !== 0) {
      throw new Error(
        `Transaction rollback failed: expected 0 embeddings, found ${stored}.`,
      );
    }

    console.log("PASS: Transaction rollback");

    console.log({
      chunks: 3,
      embeddingCalls: mockEmbedder.calls,
      forcedFailureOn: "second chunk",
      persistenceRejected: true,
      storedAfterRollback: stored,
    });
  } finally {
    // Always remove the test trigger and function.
    try {
      if (triggerCreated) {
        await pool.query(`
          DROP TRIGGER IF EXISTS ${triggerName}
          ON public.kb_chunk_embeddings;
        `);
      }
    } finally {
      try {
        if (functionCreated) {
          await pool.query(`
            DROP FUNCTION IF EXISTS public.${functionName}();
          `);
        }
      } finally {
        if (fixture) {
          await cleanupTestFixtures(tenantId, [fixture.documentId]);
        }
      }
    }
  }
}


async function testConcurrentPersistence(tenantId: string): Promise<void> {
  console.log("\nTest 8: Concurrent persistence");

  let fixture: TestFixture | undefined;

  try {
    fixture = await createTestFixture(tenantId, 3);

    const barrier = createEmbeddingBarrier(2);

    const mockEmbedderA = createBarrierMockEmbedder(barrier);
    const mockEmbedderB = createBarrierMockEmbedder(barrier);

    const serviceA = createTestService(mockEmbedderA);
    const serviceB = createTestService(mockEmbedderB);

    // Both workers process the same document version simultaneously.
    const [resultA, resultB] = await Promise.all([
      serviceA.persistDocumentEmbeddings({
        tenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      }),

      serviceB.persistDocumentEmbeddings({
        tenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      }),
    ]);

    const totalEmbeddingCalls =
      mockEmbedderA.calls + mockEmbedderB.calls;

    if (totalEmbeddingCalls !== 6) {
      throw new Error(
        `Expected 6 total embedding calls, received ${totalEmbeddingCalls}.`,
      );
    }

    const totalInserted = resultA.inserted + resultB.inserted;
    const totalSkipped = resultA.skipped + resultB.skipped;

    if (totalInserted !== 3) {
      throw new Error(
        `Expected 3 total inserted embeddings, received ${totalInserted}.`,
      );
    }

    if (totalSkipped !== 3) {
      throw new Error(
        `Expected 3 total skipped embeddings, received ${totalSkipped}.`,
      );
    }

    const storedResult = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM kb_chunk_embeddings
       WHERE tenant_id = $1
         AND document_id = $2
         AND version_id = $3
         AND provider = $4
         AND model = $5`,
      [
        tenantId,
        fixture.documentId,
        fixture.versionId,
        embeddingModelInfo.provider,
        embeddingModelInfo.model,
      ],
    );

    const stored = storedResult.rows[0]?.count ?? 0;

    if (stored !== 3) {
      throw new Error(
        `Expected 3 stored embeddings, found ${stored}.`,
      );
    }

    console.log("PASS: Concurrent persistence");

    console.log({
      workers: 2,
      workerA: {
        embeddingCalls: mockEmbedderA.calls,
        inserted: resultA.inserted,
        skipped: resultA.skipped,
      },
      workerB: {
        embeddingCalls: mockEmbedderB.calls,
        inserted: resultB.inserted,
        skipped: resultB.skipped,
      },
      totalEmbeddingCalls,
      totalInserted,
      totalSkipped,
      stored,
    });
  } finally {
    if (fixture) {
      await cleanupTestFixtures(tenantId, [fixture.documentId]);
    }
  }
}



async function main(): Promise<void> {
  const tenantId = await findTestTenant();

  await testFirstTimePersistence(tenantId);
  await testRepeatPersistence(tenantId);
  await testPartialExistingEmbeddings(tenantId);
  await testCrossTenantIsolation(tenantId);
  await testInvalidDocumentVersion(tenantId);
  await testChunkSnapshotMismatch(tenantId);
  await testInvalidVectors(tenantId);
  await testTransactionRollback(tenantId);
  await testConcurrentPersistence(tenantId);

  console.log("Tests 1–8 completed successfully.");;
}

main()
  .catch((error: unknown) => {
    console.error("Persistence test failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
