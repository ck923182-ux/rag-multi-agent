
import type {
  EmbeddingResult,
} from "./embedding.types.js";

import type {
  EmbeddingProvider,
} from "./embedding-provider.interface.js";

export class EmbeddingService {
  constructor(
    private readonly provider: EmbeddingProvider,
  ) {}

  async embedDocuments(texts: string[]): Promise<EmbeddingResult> {
    return this.provider.embed({
      texts,
      task: "document",
    });
  }

  async embedQuery(texts: string[]): Promise<EmbeddingResult> {
    return this.provider.embed({
      texts,
      task: "query",
    });
  }
}
