
import { embeddingService } from "./index.js";

async function main() {
  console.log("Testing embedding service integration...");

  const documents = await embeddingService.embedDocuments([
    "RAG retrieves relevant knowledge to answer user questions.",
    "PostgreSQL is a relational database.",
  ]);

  console.log("\nDocument results:");
  console.log("Provider:", documents.modelInfo.provider);
  console.log("Model:", documents.modelInfo.model);
  console.log("Dimensions:", documents.modelInfo.dimensions);
  console.log("Count:", documents.embeddings.length);

  const query = await embeddingService.embedQuery([
    "How does RAG retrieve knowledge?",
  ]);

  console.log("\nQuery results:");
  console.log("Provider:", query.modelInfo.provider);
  console.log("Dimensions:", query.modelInfo.dimensions);
  console.log("Count:", query.embeddings.length);

  if (
    documents.modelInfo.provider !== "huggingface-local" ||
    documents.embeddings.length !== 2 ||
    query.embeddings.length !== 1 ||
    documents.embeddings.some((vector) => vector.length !== 384) ||
    query.embeddings.some((vector) => vector.length !== 384)
  ) {
    throw new Error("Embedding service integration validation failed.");
  }

  console.log("\nEmbedding service integration test passed.");
}

main().catch((error: unknown) => {
  console.error("Integration test failed:", error);
  process.exitCode = 1;
});
