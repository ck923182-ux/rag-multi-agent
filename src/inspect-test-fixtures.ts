import { pool } from "./database/postgres.js";

async function inspect() {
  try {
    const result = await pool.query(`
      SELECT
        conrelid::regclass AS table_name,
        conname AS constraint_name,
        confrelid::regclass AS referenced_table,
        CASE confdeltype
          WHEN 'c' THEN 'CASCADE'
          WHEN 'r' THEN 'RESTRICT'
          WHEN 'n' THEN 'SET NULL'
          WHEN 'a' THEN 'NO ACTION'
          WHEN 'd' THEN 'SET DEFAULT'
        END AS on_delete
      FROM pg_constraint
      WHERE contype = 'f'
        AND connamespace = 'public'::regnamespace
        AND conrelid::regclass::text IN (
          'kb_documents',
          'kb_document_versions',
          'kb_chunks',
          'kb_chunk_embeddings'
        )
      ORDER BY table_name, constraint_name;
    `);

    console.table(result.rows);
  } finally {
    await pool.end();
  }
}

inspect().catch((error: unknown) => {
  console.error("DELETE CONSTRAINT INSPECTION FAILED:", error);
  process.exitCode = 1;
});