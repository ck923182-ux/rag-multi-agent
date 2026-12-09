
import { HuggingFaceLocalEmbeddingProvider } from "./providers/huggingface-local.provider.js";

async function main() {
  console.log("Testing local Hugging Face embeddings...");

  const provider = new HuggingFaceLocalEmbeddingProvider();

  const documentResult = await provider.embed({
    texts: [
      "RAG systems retrieve relevant knowledge before generating answers.",
      "PostgreSQL stores structured application data.",
    ],
    task: "document",
  });

  console.log("\nDocument embedding results:");
  console.log("Provider:", documentResult.modelInfo.provider);
  console.log("Model:", documentResult.modelInfo.model);
  console.log("Dimensions:", documentResult.modelInfo.dimensions);
  console.log("Embedding count:", documentResult.embeddings.length);
  console.log(
    "First vector dimensions:",
    documentResult.embeddings[0]?.length,
  );

  const queryResult = await provider.embed({
    texts: ["How does a RAG system retrieve information?"],
    task: "query",
  });

  console.log("\nQuery embedding results:");
  console.log("Embedding count:", queryResult.embeddings.length);
  console.log(
    "Query vector dimensions:",
    queryResult.embeddings[0]?.length,
  );

  const firstVector = documentResult.embeddings[0];

  if (!firstVector || firstVector.length !== 384) {
    throw new Error("Document embedding validation failed.");
  }

  if (queryResult.embeddings[0]?.length !== 384) {
    throw new Error("Query embedding validation failed.");
  }

  if (
    !firstVector.every((value) => Number.isFinite(value))
  ) {
    throw new Error("Embedding contains invalid values.");
  }

  console.log("\nLocal embedding test passed.");
}

main().catch((error: unknown) => {
  console.error("\nLocal embedding test failed:");

  if (error instanceof Error) {
    console.error(error.message);
  } else {
    console.error(error);
  }

  process.exitCode = 1;
});
