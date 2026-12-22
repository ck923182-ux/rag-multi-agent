-- Enable trigram extension for fuzzy text search.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Create trigram GIN index for chunk content.
CREATE INDEX IF NOT EXISTS idx_kb_chunks_content_trgm
ON kb_chunks
USING GIN (lower(content) gin_trgm_ops);
