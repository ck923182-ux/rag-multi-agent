
import assert from "node:assert/strict";

import type {
  EmbeddingInput,
  EmbeddingResult,
} from "./embedding.types.js";

import type { EmbeddingProvider } from "./embedding-provider.interface.js";

import { EmbeddingService } from "./embedding.service.js";

class MockEmbeddingProvider implements EmbeddingProvider {
  public calls: EmbeddingInput[] = [];

  async embed(input: EmbeddingInput): Promise<EmbeddingResult> {
    this.calls.push(input);

    return {
      embeddings: input.texts.map(() => Array(384).fill(0.1)),
      modelInfo: {
        provider: "huggingface-local",
        model: "intfloat/multilingual-e5-small",
        dimensions: 384,
      },
    };
  }
}

async function testEmbeddingService(): Promise<void> {
  const mockProvider = new MockEmbeddingProvider();
  const service = new EmbeddingService(mockProvider);

  // Test document embeddings.
  const documentResult = await service.embedDocuments([
    "RAG combines retrieval with generation.",
  ]);

  assert.equal(mockProvider.calls[0]?.task, "document");
  assert.equal(documentResult.embeddings.length, 1);
  assert.equal(documentResult.embeddings[0]?.length, 384);

  // Test query embeddings.
  const queryResult = await service.embedQuery([
    "What is RAG?",
  ]);

  assert.equal(mockProvider.calls[1]?.task, "query");
  assert.equal(queryResult.embeddings.length, 1);
  assert.equal(queryResult.embeddings[0]?.length, 384);

  console.log("PASS: Document embedding test");
  console.log("PASS: Query embedding test");
  console.log("PASS: Embedding dimensions test");
  console.log("\nAll EmbeddingService tests passed.");
}

testEmbeddingService().catch((error: unknown) => {
  console.error("EmbeddingService tests failed:", error);
  process.exitCode = 1;
});
