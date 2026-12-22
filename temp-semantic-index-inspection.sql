SELECT
    indexname,
    indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'kb_chunk_embeddings'
ORDER BY indexname;
