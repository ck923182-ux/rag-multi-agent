
import { EmbeddingService } from "./embedding.service.js";
import { createEmbeddingProvider } from "./embedding-provider.factory.js";

const embeddingProvider = createEmbeddingProvider();

export const embeddingService = new EmbeddingService(
  embeddingProvider,
);
