CREATE INDEX IF NOT EXISTS idx_kb_chunks_content_fts
ON kb_chunks
USING GIN (
    to_tsvector('english', content)
);