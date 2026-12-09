
export type EmbeddingProviderName =
  | "huggingface-local"
  | "huggingface-hosted"
  | "openai";

export type EmbeddingTask = "document" | "query";

export interface EmbeddingModelInfo {
  provider: EmbeddingProviderName;
  model: string;
  dimensions: number;
}

export interface EmbeddingInput {
  texts: string[];
  task: EmbeddingTask;
}

export interface EmbeddingResult {
  embeddings: number[][];
  modelInfo: EmbeddingModelInfo;
}

export interface EmbeddingProviderConfig {
  provider: EmbeddingProviderName;
  model: string;
  dimensions: number;
}
