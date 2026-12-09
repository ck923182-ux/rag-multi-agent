
import { env } from "../../config/env.js";

import type {
  EmbeddingModelInfo,
  EmbeddingProviderConfig,
  EmbeddingProviderName,
} from "./embedding.types.js";

const MODEL_DIMENSIONS: Record<string, number> = {
  "intfloat/multilingual-e5-small": 384,
  "text-embedding-3-small": 1536,
};

function getModelDimensions(model: string): number {
  const dimensions = MODEL_DIMENSIONS[model];

  if (!dimensions) {
    throw new Error(`Unsupported embedding model: ${model}`);
  }

  return dimensions;
}

function validateProviderModel(
  provider: EmbeddingProviderName,
  model: string,
): void {
  const isHuggingFace =
    provider === "huggingface-local" ||
    provider === "huggingface-hosted";

  if (
    isHuggingFace &&
    model !== "intfloat/multilingual-e5-small"
  ) {
    throw new Error(
      `Model ${model} is not configured for ${provider}.`,
    );
  }

  if (
    provider === "openai" &&
    model !== "text-embedding-3-small"
  ) {
    throw new Error(
      `Model ${model} is not configured for the OpenAI provider.`,
    );
  }
}

const dimensions = getModelDimensions(env.EMBEDDING_MODEL);

validateProviderModel(
  env.EMBEDDING_PROVIDER,
  env.EMBEDDING_MODEL,
);

export const embeddingConfig: EmbeddingProviderConfig = {
  provider: env.EMBEDDING_PROVIDER,
  model: env.EMBEDDING_MODEL,
  dimensions,
};

export const embeddingModelInfo: EmbeddingModelInfo = {
  ...embeddingConfig,
};
