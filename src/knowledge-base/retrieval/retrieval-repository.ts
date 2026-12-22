
import { pool } from "../../database/postgres.js";

import type {
  EmbeddingModelInfo,
} from "../embeddings/embedding.types.js";

import type {
  RetrievedChunk,
} from "./retrieval.types.js";

export interface RetrieveChunksInput {
  tenantId: string;
  queryEmbedding: number[];
  modelInfo: EmbeddingModelInfo;
  topK: number;
}

export class RetrievalRepository {
  async retrieveChunks(
    input: RetrieveChunksInput,
  ): Promise<RetrievedChunk[]> {
    this.validateInput(input);

    const {
      tenantId,
      queryEmbedding,
      modelInfo,
      topK,
    } = input;

    const vector = `[${queryEmbedding.join(",")}]`;

    const result = await pool.query<{
      chunk_id: string;
      document_id: string;
      version_id: string;
      chunk_index: number;
      content: string;
      token_count: number | null;
      distance: number;
      document_title: string;
      source_type: string;
      source_url: string | null;
    }>(
      `
      SELECT
        c.id AS chunk_id,
        d.id AS document_id,
        v.id AS version_id,
        c.chunk_index,
        c.content,
        c.token_count,

        e.embedding::VECTOR(384)
          <=> $5::VECTOR(384) AS distance,

        d.title AS document_title,
        d.source_type,
        d.source_url

      FROM kb_chunk_embeddings e

      INNER JOIN kb_chunks c
        ON c.id = e.chunk_id
        AND c.version_id = e.version_id

      INNER JOIN kb_document_versions v
        ON v.id = e.version_id
        AND v.document_id = e.document_id

      INNER JOIN kb_documents d
        ON d.id = e.document_id
        AND d.tenant_id = e.tenant_id

      WHERE e.tenant_id = $1
        AND e.provider = $2
        AND e.model = $3
        AND e.dimensions = $4
        AND d.status = 'active'
        AND d.current_version_id = v.id

      ORDER BY
        e.embedding::VECTOR(384)
          <=> $5::VECTOR(384) ASC

      LIMIT $6
      `,
      [
        tenantId,
        modelInfo.provider,
        modelInfo.model,
        modelInfo.dimensions,
        vector,
        topK,
      ],
    );

    return result.rows.map((row) => {
      const distance = Number(row.distance);

      return {
        chunkId: row.chunk_id,
        documentId: row.document_id,
        versionId: row.version_id,
        chunkIndex: row.chunk_index,
        content: row.content,
        tokenCount: row.token_count,
        distance,
        similarity: 1 - distance,
        source: {
          documentTitle: row.document_title,
          sourceType: row.source_type,
          sourceUrl: row.source_url,
        },
      };
    });
  }

  private validateInput(input: RetrieveChunksInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (input.queryEmbedding.length !== input.modelInfo.dimensions) {
      throw new Error(
        "Query embedding dimensions do not match the configured model.",
      );
    }

    if (
      !input.queryEmbedding.every(Number.isFinite)
    ) {
      throw new Error(
        "Query embedding contains invalid numeric values.",
      );
    }

    if (
      !Number.isInteger(input.topK) ||
      input.topK <= 0 ||
      input.topK > 100
    ) {
      throw new Error("topK must be an integer between 1 and 100.");
    }

    if (input.modelInfo.dimensions !== 384) {
      throw new Error(
        "The current retrieval index supports 384-dimensional embeddings only.",
      );
    }
  }
}

export const retrievalRepository = new RetrievalRepository();
