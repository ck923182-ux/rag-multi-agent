
import { pipeline } from "@huggingface/transformers";

import { embeddingModelInfo } from "../embedding.config.js";

import type {
  EmbeddingInput,
  EmbeddingResult,
} from "../embedding.types.js";

import type {
  EmbeddingProvider,
} from "../embedding-provider.interface.js";

const LOCAL_MODEL_ID = "Xenova/multilingual-e5-small";

export class HuggingFaceLocalEmbeddingProvider
  implements EmbeddingProvider
{
  private extractorPromise:
    | ReturnType<typeof pipeline<"feature-extraction">>
    | null = null;

  private getExtractor() {
    if (!this.extractorPromise) {
      this.extractorPromise = pipeline(
        "feature-extraction",
        LOCAL_MODEL_ID,
        {
          device: "cpu",
        },
      );
    }

    return this.extractorPromise;
  }

  async embed(input: EmbeddingInput): Promise<EmbeddingResult> {
    if (input.texts.length === 0) {
      throw new Error("At least one text is required for embedding.");
    }

    const texts = input.texts.map((text) => {
      const normalizedText = text.trim();

      if (!normalizedText) {
        throw new Error("Embedding input cannot contain empty text.");
      }

      const prefix =
        input.task === "document" ? "passage: " : "query: ";

      return `${prefix}${normalizedText}`;
    });

    const extractor = await this.getExtractor();

    const output = await extractor(texts, {
      pooling: "mean",
      normalize: true,
    });

    const embeddings = output.tolist() as number[][];

    if (embeddings.length !== input.texts.length) {
      throw new Error(
        "Embedding count does not match the input text count.",
      );
    }

    for (const embedding of embeddings) {
      if (embedding.length !== embeddingModelInfo.dimensions) {
        throw new Error(
          `Expected ${embeddingModelInfo.dimensions} dimensions, received ${embedding.length}.`,
        );
      }

      if (!embedding.every(Number.isFinite)) {
        throw new Error("Embedding contains invalid numeric values.");
      }
    }

    return {
      embeddings,
      modelInfo: embeddingModelInfo,
    };
  }
}
