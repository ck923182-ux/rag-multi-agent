
import type {
  EmbeddingInput,
  EmbeddingModelInfo,
  EmbeddingResult,
} from "../embedding.types.js";

import type { EmbeddingProvider } from "../embedding-provider.interface.js";

import { embeddingConfig } from "../embedding.config.js";

export class HuggingFaceEmbeddingProvider implements EmbeddingProvider {
  private readonly modelInfo: EmbeddingModelInfo;

  constructor(private readonly apiToken: string) {
    if (!apiToken.trim()) {
      throw new Error("Hugging Face API token is required.");
    }

    if (embeddingConfig.provider !== "huggingface") {
      throw new Error(
        "Embedding configuration is not set to Hugging Face.",
      );
    }

    this.modelInfo = {
      provider: embeddingConfig.provider,
      model: embeddingConfig.model,
      dimensions: embeddingConfig.dimensions,
    };
  }

  async embed(input: EmbeddingInput): Promise<EmbeddingResult> {
    if (input.texts.length === 0) {
      throw new Error("At least one text is required for embedding.");
    }

    const texts = input.texts.map((text) => {
      if (!text.trim()) {
        throw new Error("Embedding input cannot contain empty text.");
      }

      const prefix = input.task === "document" ? "passage: " : "query: ";

      return `${prefix}${text}`;
    });

    const response = await fetch(
      `https://router.huggingface.co/hf-inference/models/${this.modelInfo.model}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          inputs: texts,
          options: {
            wait_for_model: true,
          },
        }),
      },
    );

    if (!response.ok) {
      const errorBody = await response.text();

      throw new Error(
        `Hugging Face embedding request failed (${response.status}): ${errorBody}`,
      );
    }

    const data: unknown = await response.json();

    if (!Array.isArray(data)) {
      throw new Error("Invalid Hugging Face response: expected an array.");
    }

    const embeddings = data as unknown[];

    if (embeddings.length !== input.texts.length) {
      throw new Error(
        "Hugging Face returned an unexpected number of embeddings.",
      );
    }

    const validatedEmbeddings = embeddings.map((embedding, index) => {
      if (
        !Array.isArray(embedding) ||
        embedding.length !== this.modelInfo.dimensions ||
        !embedding.every(
          (value) => typeof value === "number" && Number.isFinite(value),
        )
      ) {
        throw new Error(
          `Invalid embedding at index ${index}: expected ${this.modelInfo.dimensions} finite numbers.`,
        );
      }

      return embedding as number[];
    });

    return {
      embeddings: validatedEmbeddings,
      modelInfo: this.modelInfo,
    };
  }
}
