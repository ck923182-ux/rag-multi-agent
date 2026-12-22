
import { pool } from "../../database/postgres.js";

import type {
  FtsSearchInput,
  FtsSearchResult,
} from "./fts-search.types.js";

export class FtsSearchRepository {
  async search(
    input: FtsSearchInput,
  ): Promise<FtsSearchResult[]> {
    const { tenantId, query, topK = 5 } = input;

    const result = await pool.query<{
      chunk_id: string;
      document_id: string;
      version_id: string;
      chunk_index: number;
      content: string;
      token_count: number | null;
      rank: number;
      document_title: string;
      source_type: string;
      source_url: string | null;
    }>(
      `
      WITH search_query AS (
        SELECT plainto_tsquery('english', $2) AS tsquery
      )

      SELECT
        c.id AS chunk_id,
        d.id AS document_id,
        v.id AS version_id,
        c.chunk_index,
        c.content,
        c.token_count,

        ts_rank(
          to_tsvector('english', c.content),
          sq.tsquery
        ) AS rank,

        d.title AS document_title,
        d.source_type,
        d.source_url

      FROM kb_chunks c

      INNER JOIN kb_document_versions v
        ON v.id = c.version_id

      INNER JOIN kb_documents d
        ON d.id = v.document_id

      CROSS JOIN search_query sq

      WHERE d.tenant_id = $1
        AND d.status = 'active'
        AND d.current_version_id = v.id
        AND to_tsvector('english', c.content) @@ sq.tsquery

      ORDER BY
        rank DESC,
        c.chunk_index ASC,
        c.id ASC

      LIMIT $3
      `,
      [tenantId, query, topK],
    );

    return result.rows.map((row) => ({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      versionId: row.version_id,
      chunkIndex: row.chunk_index,
      content: row.content,
      tokenCount: row.token_count,
      rank: row.rank,
      source: {
        documentTitle: row.document_title,
        sourceType: row.source_type,
        sourceUrl: row.source_url,
      },
    }));
  }
}

export const ftsSearchRepository =
  new FtsSearchRepository();
