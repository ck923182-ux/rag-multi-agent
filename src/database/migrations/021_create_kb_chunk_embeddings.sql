-- Phase 3.6: Create tenant-safe KB chunk embeddings.
-- Requires pgvector extension.
-- Initial embedding model: multilingual-e5-small (384 dimensions).

BEGIN;

-- Prevent concurrent writes while adding ownership constraints.
LOCK TABLE
    kb_documents,
    kb_document_versions,
    kb_chunks
IN SHARE ROW EXCLUSIVE MODE;

-- 1. Add composite candidate keys required for tenant-safe foreign keys.

ALTER TABLE kb_documents
    ADD CONSTRAINT uq_kb_documents_tenant_id_id
    UNIQUE (tenant_id, id);

ALTER TABLE kb_chunks
    ADD CONSTRAINT uq_kb_chunks_version_id_id
    UNIQUE (version_id, id);

-- 2. Create the embedding storage table.

CREATE TABLE kb_chunk_embeddings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    tenant_id UUID NOT NULL,
    document_id UUID NOT NULL,
    version_id UUID NOT NULL,
    chunk_id UUID NOT NULL,

    provider VARCHAR(100) NOT NULL,
    model VARCHAR(255) NOT NULL,
    dimensions INTEGER NOT NULL,

    embedding VECTOR NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_kb_chunk_embeddings_provider
        CHECK (length(trim(provider)) > 0),

    CONSTRAINT chk_kb_chunk_embeddings_model
        CHECK (length(trim(model)) > 0),

    CONSTRAINT chk_kb_chunk_embeddings_dimensions
        CHECK (
            dimensions > 0
            AND vector_dims(embedding) = dimensions
        ),

    CONSTRAINT uq_kb_chunk_embeddings_chunk_provider_model
        UNIQUE (chunk_id, provider, model),

    CONSTRAINT fk_kb_chunk_embeddings_document_tenant
        FOREIGN KEY (tenant_id, document_id)
        REFERENCES kb_documents (tenant_id, id)
        ON DELETE CASCADE,

    CONSTRAINT fk_kb_chunk_embeddings_document_version
        FOREIGN KEY (document_id, version_id)
        REFERENCES kb_document_versions (document_id, id)
        ON DELETE CASCADE,

    CONSTRAINT fk_kb_chunk_embeddings_version_chunk
        FOREIGN KEY (version_id, chunk_id)
        REFERENCES kb_chunks (version_id, id)
        ON DELETE CASCADE
);

-- 3. Support tenant/provider/model filtering.

CREATE INDEX idx_kb_chunk_embeddings_tenant_model
    ON kb_chunk_embeddings (
        tenant_id,
        provider,
        model,
        dimensions
    );

-- 4. HNSW cosine index for the initial E5 model.

CREATE INDEX idx_kb_chunk_embeddings_e5_cosine_hnsw
    ON kb_chunk_embeddings
    USING hnsw (
        (embedding::VECTOR(384)) vector_cosine_ops
    )
    WHERE provider = 'huggingface-local'
      AND model = 'intfloat/multilingual-e5-small'
      AND dimensions = 384;

COMMIT;
