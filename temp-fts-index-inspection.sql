SELECT
    tablename,
    indexname,
    indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('kb_chunks', 'kb_documents')
ORDER BY tablename, indexname;
