import { randomUUID } from "node:crypto";

import { pool } from "../database/postgres.js";

import { extractText } from "./ingestion/text-extractor.js";
import { chunkText } from "./ingestion/text-chunker.js";

import { EmbeddingPersistenceService } from "./persistence/embedding-persistence.service.js";
import { EmbeddingRepository } from "./persistence/embedding-repository.js";

import { RetrievalService } from "./retrieval/retrieval.service.js";
import { RetrievalRepository } from "./retrieval/retrieval-repository.js";
import { ContextAssembler } from "./retrieval/context-assembler.js";

import { embeddingService } from "./embeddings/index.js";
import { embeddingModelInfo } from "./embeddings/embedding.config.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "knowledge-base-e2e";

interface E2ETestFixture {
  documentId: string;
  versionId: string;
  chunkIds: string[];
  title: string;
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

async function createTestFixture(input: {
  tenantId: string;
  title: string;
  chunks: Array<{
    chunkIndex: number;
    text: string;
    tokenCount: number;
  }>;
}): Promise<E2ETestFixture> {
  const client = await pool.connect();

  const documentId = randomUUID();
  const versionId = randomUUID();
  const chunkIds = input.chunks.map(() => randomUUID());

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
        input.tenantId,
        input.title,
        "markdown",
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
      [
        versionId,
        documentId,
        1,
        randomUUID().replaceAll("-", ""),
        "pending",
      ],
    );

    await client.query(
      `
        UPDATE kb_documents
        SET current_version_id = $1,
            updated_at = NOW()
        WHERE id = $2
          AND tenant_id = $3
      `,
      [versionId, documentId, input.tenantId],
    );

    for (let index = 0; index < input.chunks.length; index++) {
      const chunk = input.chunks[index];
      const chunkId = chunkIds[index];

      if (!chunk || !chunkId) {
        throw new Error(`Missing chunk fixture at index ${index}.`);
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
          chunk.chunkIndex,
          chunk.text,
          chunk.tokenCount,
        ],
      );
    }

    await client.query("COMMIT");

    return {
      documentId,
      versionId,
      chunkIds,
      title: input.title,
    };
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

function createTestDocument(): string {
  return `
# RAG Multi-Agent Knowledge Base

## Customer Support

Our customer support agent helps users resolve order-related problems.

Customers can ask about order status, shipping delays, refunds, and product availability.

## Refund Policy

Customers can request a refund within thirty days of receiving an eligible product.

Refund requests must include the original order reference.

The support agent should verify the order before processing a refund.

## Shipping Policy

Standard shipping usually takes three to five business days.

Express shipping usually takes one to two business days.

Customers can track their shipments using their order tracking number.

## Inventory Management

The inventory agent checks available product stock before confirming an order.

When inventory is insufficient, the agent should inform the customer and avoid confirming unavailable products.
`.trim();
}
function prepareDocumentChunks(
  source: string,
): Array<{
  chunkIndex: number;
  text: string;
  tokenCount: number;
}> {
  const extracted = extractText({
    sourceType: "markdown",
    content: source,
  });

  const chunks = chunkText(extracted.text, {
    maxTokens: 500,
    overlapTokens: 60,
  });

  if (chunks.length === 0) {
    throw new Error("Document ingestion produced no chunks.");
  }

  return chunks.map((chunk) => ({
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    tokenCount: chunk.tokenCount,
  }));
}

async function runKnowledgeBaseE2ETest(): Promise<void> {
  let tenantId: string | undefined;
  const documentIds: string[] = [];

  try {
    console.log("\n=== Knowledge Base E2E Integration Test ===");

    // 1. Find existing test tenant.
    tenantId = await getTestTenantId();
    console.log("PASS: Existing test tenant found");

    // 2. Extract and chunk source document.
    const source = createTestDocument();
    const chunks = prepareDocumentChunks(source);

    console.log(`PASS: Document extracted and split into ${chunks.length} chunks`);

    // 3. Create temporary database fixtures.
    const title = `${TEST_PREFIX}-${randomUUID()}`;

    const fixture = await createTestFixture({
      tenantId,
      title,
      chunks,
    });

    documentIds.push(fixture.documentId);

    console.log("PASS: Document, version, and chunks persisted");

    // 4. Generate and persist real document embeddings.
    const persistenceService = new EmbeddingPersistenceService(
      new EmbeddingRepository(),
      embeddingService,
    );

    const firstPersistence =
      await persistenceService.persistDocumentEmbeddings({
        tenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      });

    if (firstPersistence.inserted <= 0) {
      throw new Error("Initial embedding persistence inserted no embeddings.");
    }

    console.log(
      `PASS: Generated and persisted ${firstPersistence.inserted} embeddings`,
    );

    // 5. Verify idempotency.
    const secondPersistence =
      await persistenceService.persistDocumentEmbeddings({
        tenantId,
        documentId: fixture.documentId,
        versionId: fixture.versionId,
      });

    if (secondPersistence.inserted !== 0) {
      throw new Error("Repeated persistence unexpectedly inserted embeddings.");
    }

    console.log("PASS: Repeated persistence skipped existing embeddings");

    // 6. Retrieve relevant chunks.
    const retrievalService = new RetrievalService(
      new RetrievalRepository(),
      embeddingService,
      embeddingModelInfo,
    );

    const retrieval = await retrievalService.retrieve({
      tenantId,
      query: "How many days does a customer have to request a refund?",
      topK: 5,
    });

    if (retrieval.chunks.length === 0) {
      throw new Error("Retrieval returned no relevant chunks.");
    }

    console.log(
      `PASS: Retrieved ${retrieval.chunks.length} relevant chunks`,
    );

    // 7. Assemble context.
    const contextAssembler = new ContextAssembler();

    const context = contextAssembler.assemble({
      retrieval,
    });

    if (!context.context || !context.context.includes("thirty days")) {
      throw new Error("Assembled context did not contain the expected refund policy.");
    }

    if (!context.context.includes(title)) {
      throw new Error("Assembled context did not contain the expected document title.");
    }

    console.log("PASS: Context contains refund policy and source document");

    console.log("\nALL KNOWLEDGE BASE E2E TESTS PASSED");
  } finally {
    if (tenantId && documentIds.length > 0) {
      await cleanupTestFixtures(tenantId, documentIds);
      console.log("PASS: Temporary test fixtures cleaned up");
    }
  }
}

runKnowledgeBaseE2ETest()
  .catch((error: unknown) => {
    console.error("\nKNOWLEDGE BASE E2E TEST FAILED");

    if (error instanceof Error) {
      console.error(error.message);
      console.error(error.stack);
    } else {
      console.error(error);
    }

    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });