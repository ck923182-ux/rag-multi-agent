SELECT
    COUNT(*) AS total_embeddings,
    COUNT(DISTINCT tenant_id) AS tenant_count,
    COUNT(DISTINCT document_id) AS document_count,
    COUNT(DISTINCT model) AS model_count
FROM kb_chunk_embeddings;

SELECT
    relname,
    n_live_tup,
    last_analyze,
    last_autoanalyze
FROM pg_stat_user_tables
WHERE relname = 'kb_chunk_embeddings';
