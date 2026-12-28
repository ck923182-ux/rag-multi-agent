import { pool } from "../../database/postgres.js";

import type {
  FuzzySearchInput,
  FuzzySearchResult,
} from "./fuzzy-search.types.js";

export class FuzzySearchRepository {
  async search(
    input: FuzzySearchInput,
  ): Promise<FuzzySearchResult[]> {
    const {
      tenantId,
      query,
      topK = 5,
      threshold = 0.30,
    } = input;

    const client = await pool.connect();

    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      await client.query(
        `
        SELECT set_config(
          'pg_trgm.word_similarity_threshold',
          $1,
          true
        )
        `,
        [String(threshold)],
      );

      const result = await client.query<{
        chunk_id: string;
        document_id: string;
        version_id: string;
        chunk_index: number;
        content: string;
        token_count: number | null;
        similarity: number;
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

          word_similarity(
            lower($2),
            lower(c.content)
          ) AS similarity,

          d.title AS document_title,
          d.source_type,
          d.source_url

        FROM kb_chunks c

        INNER JOIN kb_document_versions v
          ON v.id = c.version_id

        INNER JOIN kb_documents d
          ON d.id = v.document_id

        WHERE d.tenant_id = $1
          AND d.status = 'active'
          AND d.current_version_id = v.id
          AND lower($2) <% lower(c.content)

        ORDER BY
          similarity DESC,
          c.id ASC

        LIMIT $3
        `,
        [tenantId, query, topK],
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return result.rows.map((row) => ({
        chunkId: row.chunk_id,
        documentId: row.document_id,
        versionId: row.version_id,
        chunkIndex: row.chunk_index,
        content: row.content,
        tokenCount: row.token_count,
        similarity: Number(row.similarity),
        source: {
          documentTitle: row.document_title,
          sourceType: row.source_type,
          sourceUrl: row.source_url,
        },
      }));
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original database error.
        }
      }

      throw error;
    } finally {
      client.release();
    }
  }
}

export const fuzzySearchRepository =
  new FuzzySearchRepository();
