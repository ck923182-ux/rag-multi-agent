
import { env } from "../../config/env.js";

import type { EmbeddingProvider } from "./embedding-provider.interface.js";

import { embeddingConfig } from "./embedding.config.js";
import { HuggingFaceEmbeddingProvider } from "./providers/huggingface.provider.js";

export function createEmbeddingProvider(): EmbeddingProvider {
  switch (embeddingConfig.provider) {
    case "huggingface": {
      if (!env.HF_TOKEN) {
        throw new Error(
          "HF_TOKEN is required when using the Hugging Face embedding provider.",
        );
      }

      return new HuggingFaceEmbeddingProvider(env.HF_TOKEN);
    }

    case "openai": {
      throw new Error(
        "OpenAI embedding provider has not been implemented yet.",
      );
    }

    default: {
      throw new Error("Unsupported embedding provider.");
    }
  }
}
