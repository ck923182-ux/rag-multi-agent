
import { randomUUID } from "node:crypto";

import { pool } from "../../database/postgres.js";

import {
  embeddingModelInfo,
} from "../embeddings/embedding.config.js";

import {
  EmbeddingService,
} from "../embeddings/embedding.service.js";

import {
  createEmbeddingProvider,
} from "../embeddings/embedding-provider.factory.js";

import { RetrievalRepository } from "./retrieval-repository.js";

const TEST_TENANT_SLUG = "agent-table-test";
const TEST_PREFIX = "pgvector-consistency-test";

const TEST_DOCUMENTS = [
  {
    title: "refund-policy",
    content:
      "Customers can request a refund within 30 days of purchasing a product. Refunds are processed to the original payment method.",
  },
  {
    title: "return-policy",
    content:
      "Products can be returned within 14 days if they are unused and in their original packaging. Contact customer support to arrange a return.",
  },
  {
    title: "shipping-policy",
    content:
      "Orders are shipped within two business days. Standard delivery usually takes three to five business days.",
  },
];

const TEST_QUERY =
  "I purchased a product and want to get my money back.";

interface TestFixture {
  documentIds: string[];
}

function assert(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function cosineSimilarity(
  first: number[],
  second: number[],
): number {
  assert(
    first.length === second.length,
    "Cannot compare vectors with different dimensions.",
  );

  let dotProduct = 0;
  let firstNorm = 0;
  let secondNorm = 0;

  for (let index = 0; index < first.length; index += 1) {
    const firstValue = first[index]!;
    const secondValue = second[index]!;

    dotProduct += firstValue * secondValue;
    firstNorm += firstValue * firstValue;
    secondNorm += secondValue * secondValue;
  }

  const denominator = Math.sqrt(firstNorm * secondNorm);

  assert(denominator > 0, "Cannot compare zero-length vectors.");

  return dotProduct / denominator;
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
    throw new Error(
      `Test tenant "${TEST_TENANT_SLUG}" was not found.`,
    );
  }

  return tenant.id;
}

async function cleanupFixtures(
  tenantId: string,
  fixture: TestFixture,
  prefix: string,
): Promise<void> {
  if (fixture.documentIds.length === 0) {
    return;
  }

  await pool.query(
    `
    DELETE FROM kb_documents
    WHERE tenant_id = $1
      AND id = ANY($2::UUID[])
      AND title LIKE $3
    `,
    [
      tenantId,
      fixture.documentIds,
      `${prefix}-%`,
    ],
  );
}

async function runPgvectorConsistencyTest(): Promise<void> {
  const tenantId = await getTestTenantId();

  const prefix = `${TEST_PREFIX}-${randomUUID()}`;

  const fixture: TestFixture = {
    documentIds: [],
  };

  try {
    console.log("\n=== pgvector Consistency Test ===");

    console.log("\nStep 1: Initialize local embedding provider");

    const provider = createEmbeddingProvider();
    const embeddingService = new EmbeddingService(provider);

    console.log(
      `Provider: ${embeddingModelInfo.provider}`,
    );
    console.log(
      `Model: ${embeddingModelInfo.model}`,
    );
    console.log(
      `Dimensions: ${embeddingModelInfo.dimensions}`,
    );

    assert(
      embeddingModelInfo.provider === "huggingface-local",
      "This test expects the local Hugging Face provider.",
    );

    console.log("\nStep 2: Generate document embeddings");

    const documentTexts = TEST_DOCUMENTS.map(
      (document) => document.content,
    );

    const documentEmbeddingResult =
      await embeddingService.embedDocuments(documentTexts);

    assert(
      documentEmbeddingResult.embeddings.length ===
        TEST_DOCUMENTS.length,
      "Document embedding count mismatch.",
    );

    assert(
      documentEmbeddingResult.modelInfo.model ===
        embeddingModelInfo.model,
      "Document embedding model mismatch.",
    );

    console.log(
      `Generated ${documentEmbeddingResult.embeddings.length} document embeddings.`,
    );

    console.log("\nStep 3: Generate query embedding");

    const queryEmbeddingResult =
      await embeddingService.embedQuery([TEST_QUERY]);

    const queryVector = queryEmbeddingResult.embeddings[0];

    assert(
      queryVector !== undefined,
      "Query embedding was not generated.",
    );

    assert(
      queryEmbeddingResult.modelInfo.model ===
        embeddingModelInfo.model,
      "Query embedding model mismatch.",
    );

    console.log("Query embedding generated.");

    console.log("\nStep 4: Calculate in-memory cosine similarity");

    const expectedResults = TEST_DOCUMENTS.map(
      (document, index) => {
        const vector = documentEmbeddingResult.embeddings[index];

        assert(
          vector !== undefined,
          `Missing embedding for ${document.title}.`,
        );

        return {
          title: document.title,
          similarity: cosineSimilarity(queryVector, vector),
        };
      },
    ).sort(
      (first, second) =>
        second.similarity - first.similarity,
    );

    for (const result of expectedResults) {
      console.log(
        `${result.title}: ${result.similarity.toFixed(6)}`,
      );
    }

    console.log("\nStep 5: Persist temporary test fixtures");

    for (const [index, document] of TEST_DOCUMENTS.entries()) {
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
        VALUES ($1, $2, $3, 'test', NULL, 'active')
        `,
        [
          documentId,
          tenantId,
          `${prefix}-${document.title}`,
        ],
      );

      fixture.documentIds.push(documentId);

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
        VALUES ($1, $2, 1, $3, 'pending')
        `,
        [
          versionId,
          documentId,
          randomUUID().replaceAll("-", ""),
        ],
      );

      await pool.query(
        `
        UPDATE kb_documents
        SET current_version_id = $1,
            updated_at = NOW()
        WHERE id = $2
          AND tenant_id = $3
        `,
        [versionId, documentId, tenantId],
      );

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
        VALUES ($1, $2, 0, $3, NULL)
        `,
        [chunkId, versionId, document.content],
      );

      const vector = documentEmbeddingResult.embeddings[index];

      assert(
        vector !== undefined,
        `Missing embedding for ${document.title}.`,
      );

      assert(
        vector.length === embeddingModelInfo.dimensions &&
          vector.every(Number.isFinite),
        `Invalid embedding for ${document.title}.`,
      );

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
          tenantId,
          documentId,
          versionId,
          chunkId,
          embeddingModelInfo.provider,
          embeddingModelInfo.model,
          embeddingModelInfo.dimensions,
          `[${vector.join(",")}]`,
        ],
      );
    }

    console.log(
      `Persisted ${fixture.documentIds.length} temporary documents and embeddings.`,
    );

    console.log("\nStep 6: Retrieve using PostgreSQL pgvector");

    const repository = new RetrievalRepository();

    const actualResults = await repository.retrieveChunks({
      tenantId,
      queryEmbedding: queryVector,
      modelInfo: embeddingModelInfo,
      topK: 100,
    });

    const fixtureResults = actualResults.filter(
      (result) => fixture.documentIds.includes(result.documentId),
    );

    assert(
      fixtureResults.length === TEST_DOCUMENTS.length,
      `Expected ${TEST_DOCUMENTS.length} results, received ${fixtureResults.length}.`,
    );

    console.log("\nPostgreSQL results:");

    for (const result of fixtureResults) {
      console.log(
        `${result.source.documentTitle}: ${result.similarity.toFixed(6)}`,
      );
    }

    console.log("\nStep 7: Compare ranking and similarity");

    const expectedByTitle = new Map(
      expectedResults.map((result) => [
        result.title,
        result,
      ]),
    );

    for (let index = 0; index < fixtureResults.length; index += 1) {
      const actual = fixtureResults[index];

      assert(
        actual !== undefined,
        `Missing PostgreSQL result at position ${index}.`,
      );

      const title = actual.source.documentTitle.replace(
        `${prefix}-`,
        "",
      );

      const expected = expectedByTitle.get(title);

      assert(
        expected !== undefined,
        `Unexpected PostgreSQL result: ${title}.`,
      );

      const similarityDifference = Math.abs(
        actual.similarity - expected.similarity,
      );

      assert(
        similarityDifference < 0.0001,
        `Similarity mismatch for ${title}: expected ${expected.similarity}, received ${actual.similarity}.`,
      );

      assert(
        expectedResults[index]?.title === title,
        `Ranking mismatch at position ${index + 1}: expected ${expectedResults[index]?.title}, received ${title}.`,
      );

      console.log(
        `PASS: ${title} | difference: ${similarityDifference.toFixed(8)}`,
      );
    }

    console.log("\nALL PGVECTOR CONSISTENCY CHECKS PASSED");
  } finally {
    console.log("\nCleaning up temporary test fixtures...");

    await cleanupFixtures(tenantId, fixture, prefix);

    console.log("Temporary fixture cleanup completed.");

    await pool.end();
  }
}

await runPgvectorConsistencyTest();
