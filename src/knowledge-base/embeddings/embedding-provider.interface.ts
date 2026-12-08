import type {
  EmbeddingInput,
  EmbeddingResult,
} from "./embedding.types.js";

export interface EmbeddingProvider {
  embed(input: EmbeddingInput): Promise<EmbeddingResult>;
}