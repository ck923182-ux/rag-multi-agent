import { pool } from "../../database/postgres.js";
import { embeddingModelInfo } from "../embeddings/embedding.config.js";
import { embeddingService } from "../embeddings/index.js";
import type { EmbeddingService } from "../embeddings/embedding.service.js";

import type {
  EmbeddingPersistenceResult,
  PersistDocumentEmbeddingsInput,
} from "./embedding-persistence.types.js";
import {
  EmbeddingRepository,
  type KnowledgeBaseChunk,
} from "./embedding-repository.js";

export class EmbeddingPersistenceService {
  constructor(
    private readonly repository: EmbeddingRepository,
    private readonly embedder: Pick<
      EmbeddingService,
      "embedDocuments"
    > = embeddingService,
  ) {}

  async persistDocumentEmbeddings(
    input: PersistDocumentEmbeddingsInput,
  ): Promise<EmbeddingPersistenceResult> {
    const { tenantId, documentId, versionId } = input;

    // 1. Validate tenant/document/version ownership.
    await this.repository.validateDocumentVersion(
      tenantId,
      documentId,
      versionId,
    );

    // 2. Retrieve all chunks belonging to the version.
    const client = await pool.connect();

    let chunks: KnowledgeBaseChunk[];

    try {
      chunks = await this.repository.getVersionChunks(
        client,
        tenantId,
        documentId,
        versionId,
      );
    } finally {
      client.release();
    }

    if (chunks.length === 0) {
      throw new Error("No chunks found for the requested document version.");
    }

    // 3. Generate embeddings only for missing chunks.
    const modelInfo = embeddingModelInfo;

    const readClient = await pool.connect();

    let existingChunkIds: Map<string, number>;
    try {
      existingChunkIds = await this.repository.getExistingEmbeddingChunkIds(
        readClient,
        tenantId,
        documentId,
        versionId,
        modelInfo,
      );
    } finally {
      readClient.release();
    }

    const missingChunks = chunks.filter(
      (chunk) => !existingChunkIds.has(chunk.id),
    );

    if (missingChunks.length === 0) {
      return {
        inserted: 0,
        skipped: chunks.length,
        modelInfo,
      };
    }

    const embeddingResult = await this.embedder.embedDocuments(
      missingChunks.map((chunk) => chunk.content),
    );

    // 4. Validate embedding result and map vectors to chunk IDs.
    if (embeddingResult.embeddings.length !== missingChunks.length) {
      throw new Error(
        "Embedding count does not match the missing chunk count.",
      );
    }

    if (
      embeddingResult.modelInfo.provider !== modelInfo.provider ||
      embeddingResult.modelInfo.model !== modelInfo.model ||
      embeddingResult.modelInfo.dimensions !== modelInfo.dimensions
    ) {
      throw new Error(
        "Embedding model information changed during persistence.",
      );
    }

    const records = missingChunks.map((chunk, index) => {
      const embedding = embeddingResult.embeddings[index];

      if (!embedding) {
        throw new Error(`Missing embedding for chunk ${chunk.id}.`);
      }

      return {
        chunkId: chunk.id,
        embedding,
        modelInfo: embeddingResult.modelInfo,
      };
    });

    // 5. Persist the complete batch transactionally.
    const inserted = await this.repository.saveEmbeddings(
      tenantId,
      documentId,
      versionId,
      chunks,
      records,
    );

    // 6. Return persistence summary.
    return {
      inserted,
      skipped: chunks.length - inserted,
      modelInfo: embeddingResult.modelInfo,
    };
  }
}

export const embeddingPersistenceService = new EmbeddingPersistenceService(
  new EmbeddingRepository(),
);
