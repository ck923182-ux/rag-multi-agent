
import { env } from "../../config/env.js";

import { embeddingService } from "./index.js";

async function testRealHuggingFaceEmbedding(): Promise<void> {
  if (!env.HF_TOKEN?.trim()) {
    throw new Error("HF_TOKEN is not configured.");
  }

  console.log("Testing real Hugging Face API...");

  const documentResult = await embeddingService.embedDocuments([
    "RAG combines information retrieval with language generation.",
  ]);

  const queryResult = await embeddingService.embedQuery([
    "What is retrieval augmented generation?",
  ]);

  // Validate document embedding.
  const documentVector = documentResult.embeddings[0];

  if (!documentVector || documentVector.length !== 384) {
    throw new Error("Invalid document embedding dimensions.");
  }

  // Validate query embedding.
  const queryVector = queryResult.embeddings[0];

  if (!queryVector || queryVector.length !== 384) {
    throw new Error("Invalid query embedding dimensions.");
  }

  // Validate numeric values.
  if (
    !documentVector.every(Number.isFinite) ||
    !queryVector.every(Number.isFinite)
  ) {
    throw new Error("Embedding contains invalid numeric values.");
  }

  console.log("PASS: Real document embedding generated");
  console.log("PASS: Real query embedding generated");
  console.log("PASS: Both vectors contain 384 dimensions");

  console.log("Document model:", documentResult.modelInfo.model);
  console.log("Query model:", queryResult.modelInfo.model);

  console.log("\nReal Hugging Face API test passed.");
}

testRealHuggingFaceEmbedding().catch((error: unknown) => {
  console.error("Real Hugging Face API test failed:");

  if (error instanceof Error) {
    console.error(error.message);
  } else {
    console.error("Unknown error");
  }

  process.exitCode = 1;
});
