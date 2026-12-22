
import { embeddingModelInfo } from "../embeddings/embedding.config.js";
import { embeddingService } from "../embeddings/index.js";

import type { EmbeddingService } from "../embeddings/embedding.service.js";
import type { EmbeddingModelInfo } from "../embeddings/embedding.types.js";

import {
  retrievalRepository,
} from "./retrieval-repository.js";

import type {
  RetrievalInput,
  RetrievalResult,
} from "./retrieval.types.js";

import type {
  RetrievalRepository,
} from "./retrieval-repository.js";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 100;

export class RetrievalService {
  constructor(
    private readonly repository: Pick<
      RetrievalRepository,
      "retrieveChunks"
    > = retrievalRepository,

    private readonly embedder: Pick<
      EmbeddingService,
      "embedQuery"
    > = embeddingService,

    private readonly modelInfo: EmbeddingModelInfo = embeddingModelInfo,
  ) {}

  async retrieve(
    input: RetrievalInput,
  ): Promise<RetrievalResult> {
    this.validateInput(input);

    const topK = input.topK ?? DEFAULT_TOP_K;

    if (
      !Number.isInteger(topK) ||
      topK <= 0 ||
      topK > MAX_TOP_K
    ) {
      throw new Error(
        `topK must be an integer between 1 and ${MAX_TOP_K}.`,
      );
    }

    const embeddingResult = await this.embedder.embedQuery([
      input.query.trim(),
    ]);

    this.validateEmbeddingResult(embeddingResult);

    const queryEmbedding = embeddingResult.embeddings[0];

    if (!queryEmbedding) {
      throw new Error("Query embedding was not generated.");
    }

    const chunks = await this.repository.retrieveChunks({
      tenantId: input.tenantId,
      queryEmbedding,
      modelInfo: embeddingResult.modelInfo,
      topK,
    });

    return {
      query: input.query.trim(),
      tenantId: input.tenantId,
      modelInfo: embeddingResult.modelInfo,
      totalResults: chunks.length,
      chunks,
    };
  }

  private validateInput(input: RetrievalInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!input.query.trim()) {
      throw new Error("Query cannot be empty.");
    }
  }

  private validateEmbeddingResult(
    result: {
      embeddings: number[][];
      modelInfo: EmbeddingModelInfo;
    },
  ): void {
    const actual = result.modelInfo;
    const expected = this.modelInfo;

    if (
      actual.provider !== expected.provider ||
      actual.model !== expected.model ||
      actual.dimensions !== expected.dimensions
    ) {
      throw new Error(
        "Query embedding model does not match the configured retrieval model.",
      );
    }

    if (result.embeddings.length !== 1) {
      throw new Error(
        "Expected exactly one query embedding.",
      );
    }

    const vector = result.embeddings[0];

    if (
      !vector ||
      vector.length !== actual.dimensions ||
      !vector.every(Number.isFinite)
    ) {
      throw new Error(
        "Query embedding has invalid dimensions or numeric values.",
      );
    }
  }
}

export const retrievalService = new RetrievalService();
