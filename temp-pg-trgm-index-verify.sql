SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'kb_chunks'
  AND indexname = 'idx_kb_chunks_content_trgm';
