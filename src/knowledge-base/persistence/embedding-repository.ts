import type { PoolClient } from "pg";

import { pool } from "../../database/postgres.js";

import type { EmbeddingModelInfo } from "../embeddings/embedding.types.js";

export interface KnowledgeBaseChunk {
  id: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
}

export interface ExistingEmbeddingChunk {
  chunkId: string;
  dimensions: number;
}

export interface PersistEmbeddingRecord {
  chunkId: string;
  embedding: number[];
  modelInfo: EmbeddingModelInfo;
}

export class EmbeddingRepository {
  /**
   * Validate tenant, document and version ownership.
   */
  async validateDocumentVersion(
    tenantId: string,
    documentId: string,
    versionId: string,
  ): Promise<void> {
    const result = await pool.query(
      `
      SELECT 1
      FROM kb_documents d
      JOIN kb_document_versions v
        ON v.document_id = d.id
      WHERE d.tenant_id = $1
        AND d.id = $2
        AND v.id = $3
      LIMIT 1
      `,
      [tenantId, documentId, versionId],
    );

    if (result.rowCount !== 1) {
      throw new Error(
        "Document version does not belong to the requested tenant and document.",
      );
    }
  }

  /**
   * Get all chunks belonging to a document version.
   */
  async getVersionChunks(
    client: PoolClient,
    tenantId: string,
    documentId: string,
    versionId: string,
  ): Promise<KnowledgeBaseChunk[]> {
    const result = await client.query<{
      id: string;
      chunk_index: number;
      content: string;
      token_count: number | null;
    }>(
      `
      SELECT
        c.id,
        c.chunk_index,
        c.content,
        c.token_count
      FROM kb_chunks c
      JOIN kb_document_versions v
        ON v.id = c.version_id
      JOIN kb_documents d
        ON d.id = v.document_id
      WHERE d.tenant_id = $1
        AND d.id = $2
        AND v.id = $3
      ORDER BY c.chunk_index ASC
      `,
      [tenantId, documentId, versionId],
    );

    return result.rows.map((row) => ({
      id: row.id,
      chunkIndex: row.chunk_index,
      content: row.content,
      tokenCount: row.token_count,
    }));
  }

  /**
   * Find chunks that already have embeddings for this model.
   */

  async getExistingEmbeddingChunkIds(
    client: PoolClient,
    tenantId: string,
    documentId: string,
    versionId: string,
    modelInfo: EmbeddingModelInfo,
  ): Promise<Map<string, number>> {
    const result = await client.query<{
      chunk_id: string;
      dimensions: number;
    }>(
      `SELECT
       e.chunk_id,
       e.dimensions
     FROM kb_chunk_embeddings e
     JOIN kb_document_versions v
       ON v.id = e.version_id
     JOIN kb_documents d
       ON d.id = v.document_id
     WHERE e.tenant_id = $1
       AND e.document_id = $2
       AND e.version_id = $3
       AND e.provider = $4
       AND e.model = $5
       AND d.tenant_id = $1`,
      [tenantId, documentId, versionId, modelInfo.provider, modelInfo.model],
    );

    const existingEmbeddings = new Map<string, number>();

    for (const row of result.rows) {
      if (row.dimensions !== modelInfo.dimensions) {
        throw new Error(
          `Embedding dimension mismatch for chunk ${row.chunk_id}. ` +
            `Stored: ${row.dimensions}, expected: ${modelInfo.dimensions}.`,
        );
      }

      existingEmbeddings.set(row.chunk_id, row.dimensions);
    }

    return existingEmbeddings;
  }

  /**
   * Persist embeddings atomically.
   * Existing embeddings are skipped.
   */
  async saveEmbeddings(
    tenantId: string,
    documentId: string,
    versionId: string,
    expectedChunks: KnowledgeBaseChunk[],
    records: PersistEmbeddingRecord[],
  ): Promise<number> {
    if (records.length === 0) {
      return 0;
    }

    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      // Lock document/version ownership rows.
      const ownershipResult = await client.query(
        `
      SELECT d.id
      FROM kb_documents d
      JOIN kb_document_versions v
        ON v.document_id = d.id
      WHERE d.tenant_id = $1
        AND d.id = $2
        AND v.id = $3
      FOR UPDATE OF d, v
      `,
        [tenantId, documentId, versionId],
      );

      if (ownershipResult.rowCount !== 1) {
        throw new Error(
          "Cannot persist embeddings: invalid tenant/document/version ownership.",
        );
      }

      // Validate chunk ownership.
      const chunkIds = [...new Set(records.map((record) => record.chunkId))];



// Validate the expected chunk snapshot.
const snapshotResult = await client.query<{
  id: string;
  content: string;
  chunk_index: number;
  token_count: number | null;
}>(
  `
  SELECT
    c.id,
    c.content,
    c.chunk_index,
    c.token_count
  FROM kb_chunks c
  JOIN kb_document_versions v
    ON v.id = c.version_id
  JOIN kb_documents d
    ON d.id = v.document_id
  WHERE d.tenant_id = $1
    AND d.id = $2
    AND v.id = $3
  ORDER BY c.chunk_index ASC
  FOR UPDATE OF c
  `,
  [tenantId, documentId, versionId],
);

if (snapshotResult.rows.length !== expectedChunks.length) {
  throw new Error(
    "Chunk snapshot changed during embedding generation.",
  );
}

for (let index = 0; index < expectedChunks.length; index++) {
  const expected = expectedChunks[index];
  const actual = snapshotResult.rows[index];

  if (
    !expected ||
    !actual ||
    expected.id !== actual.id ||
    expected.content !== actual.content ||
    expected.chunkIndex !== actual.chunk_index ||
    expected.tokenCount !== actual.token_count
  ) {
    throw new Error(
      "Chunk snapshot changed during embedding generation.",
    );
  }
}



      if (chunkIds.length !== records.length) {
        throw new Error("Duplicate chunk IDs found in the embedding batch.");
      }

      const chunkResult = await client.query<{ id: string }>(
        `
        SELECT c.id
        FROM kb_chunks c
        JOIN kb_document_versions v
            ON v.id = c.version_id
        JOIN kb_documents d
            ON d.id = v.document_id
        WHERE d.tenant_id = $1
            AND d.id = $2
            AND v.id = $3
            AND c.id = ANY($4::uuid[])
        FOR UPDATE OF c
        `,
        [tenantId, documentId, versionId, chunkIds],
      );

      if (chunkResult.rowCount !== chunkIds.length) {
        throw new Error(
          "One or more chunks do not belong to the requested version.",
        );
      }

      // Validate model metadata.
      const firstRecord = records[0];

      if (!firstRecord) {
        throw new Error("Embedding records cannot be empty.");
      }

      const modelInfo = firstRecord.modelInfo;

      for (const record of records) {
        if (
          record.modelInfo.provider !== modelInfo.provider ||
          record.modelInfo.model !== modelInfo.model ||
          record.modelInfo.dimensions !== modelInfo.dimensions
        ) {
          throw new Error(
            "All embedding records must use the same provider, model and dimensions.",
          );
        }

        if (
          record.embedding.length !== modelInfo.dimensions ||
          !record.embedding.every(Number.isFinite)
        ) {
          throw new Error(
            `Invalid embedding vector for chunk ${record.chunkId}.`,
          );
        }
      }

      // Insert embeddings.
      let insertedCount = 0;

      for (const record of records) {
        const vectorValue = `[${record.embedding.join(",")}]`;

        const insertResult = await client.query(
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
        ON CONFLICT (chunk_id, provider, model)
        DO NOTHING
        RETURNING id
        `,
          [
            tenantId,
            documentId,
            versionId,
            record.chunkId,
            record.modelInfo.provider,
            record.modelInfo.model,
            record.modelInfo.dimensions,
            vectorValue,
          ],
        );

        if (insertResult.rowCount === 1) {
          insertedCount += 1;
        }
      }

      await client.query("COMMIT");
      transactionStarted = false;

      return insertedCount;
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original database/application error.
        }
      }

      throw error;
    } finally {
      client.release();
    }
  }
}
