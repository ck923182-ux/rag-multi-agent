
import type { EmbeddingModelInfo } from "../embeddings/embedding.types.js";

export interface RetrievalInput {
  tenantId: string;
  query: string;
  topK?: number;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;

  distance: number;
  similarity: number;

  source: RetrievalSource;
}

export interface RetrievalSource {
  documentTitle: string;
  sourceType: string;
  sourceUrl: string | null;
}

export interface RetrievalResult {
  query: string;
  tenantId: string;
  modelInfo: EmbeddingModelInfo;
  totalResults: number;
  chunks: RetrievedChunk[];
}

export interface RetrievalOptions {
  topK: number;
  minSimilarity?: number;
}
