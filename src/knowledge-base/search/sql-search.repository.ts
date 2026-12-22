
import { pool } from "../../database/postgres.js";

import type {
  SqlSearchInput,
  SqlSearchResult,
} from "./sql-search.types.js";

export class SqlSearchRepository {
  async search(
    input: SqlSearchInput,
  ): Promise<SqlSearchResult[]> {
    const { tenantId, query, topK = 5 } = input;

    const searchPattern = `%${query.trim()}%`;

    const result = await pool.query<{
      chunk_id: string;
      document_id: string;
      version_id: string;
      chunk_index: number;
      content: string;
      token_count: number | null;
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
        AND c.content ILIKE $2

      ORDER BY
        c.chunk_index ASC,
        c.id ASC

      LIMIT $3
      `,
      [tenantId, searchPattern, topK],
    );

    return result.rows.map((row) => ({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      versionId: row.version_id,
      chunkIndex: row.chunk_index,
      content: row.content,
      tokenCount: row.token_count,
      source: {
        documentTitle: row.document_title,
        sourceType: row.source_type,
        sourceUrl: row.source_url,
      },
    }));
  }
}

export const sqlSearchRepository = new SqlSearchRepository();
