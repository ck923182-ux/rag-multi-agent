
import type {
  EmbeddingModelInfo,
} from "../embeddings/embedding.types.js";

export interface PersistDocumentEmbeddingsInput {
  tenantId: string;
  documentId: string;
  versionId: string;
}

export interface EmbeddingPersistenceResult {
  inserted: number;
  skipped: number;
  modelInfo: EmbeddingModelInfo;
}

export interface EmbeddingPersistenceSummary {
  totalChunks: number;
  existingEmbeddings: number;
  generatedEmbeddings: number;
  insertedEmbeddings: number;
  skippedEmbeddings: number;
}
