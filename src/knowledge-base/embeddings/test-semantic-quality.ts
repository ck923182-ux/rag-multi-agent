
import assert from "node:assert/strict";

import { embeddingService } from "./index.js";

function calculateL2Norm(vector: number[]): number {
  const sumOfSquares = vector.reduce(
    (sum, value) => sum + value * value,
    0,
  );

  return Math.sqrt(sumOfSquares);
}

function calculateCosineSimilarity(
  vectorA: number[],
  vectorB: number[],
): number {
  if (vectorA.length !== vectorB.length) {
    throw new Error("Vector dimensions must match.");
  }

  const dotProduct = vectorA.reduce(
    (sum, value, index) => sum + value * (vectorB[index] ?? 0),
    0,
  );

  const normA = calculateL2Norm(vectorA);
  const normB = calculateL2Norm(vectorB);

  if (normA === 0 || normB === 0) {
    throw new Error("Cannot compare zero vectors.");
  }

  return dotProduct / (normA * normB);
}

async function main(): Promise<void> {
  console.log("=== Semantic Embedding Quality Experiments ===");

  // Experiment A: Vector validation.
  console.log("\nExperiment A: Vector validation");

  const documents = [
    "Customers can request a refund for eligible purchases.",
    "PostgreSQL supports relational database operations.",
  ];

  const documentResult =
    await embeddingService.embedDocuments(documents);

  const queryResult = await embeddingService.embedQuery([
    "How can a customer get their money back?",
  ]);

  assert.equal(documentResult.embeddings.length, 2);
  assert.equal(queryResult.embeddings.length, 1);

  const allVectors = [
    ...documentResult.embeddings,
    ...queryResult.embeddings,
  ];

  for (const vector of allVectors) {
    assert.equal(vector.length, 384);
    assert.ok(vector.every(Number.isFinite));

    const norm = calculateL2Norm(vector);

    assert.ok(
      Math.abs(norm - 1) < 0.001,
      `Expected normalized vector, received L2 norm ${norm}`,
    );

    console.log(`PASS: Vector dimension = ${vector.length}`);
    console.log(`PASS: L2 norm = ${norm.toFixed(6)}`);
  }

  console.log("PASS: All vectors are finite and normalized.");

  // Experiment B: English semantic similarity.
  console.log("\nExperiment B: Semantic similarity");

  const queryVector = queryResult.embeddings[0];
  const relevantDocumentVector = documentResult.embeddings[0];
  const irrelevantDocumentVector = documentResult.embeddings[1];

  assert.ok(queryVector);
  assert.ok(relevantDocumentVector);
  assert.ok(irrelevantDocumentVector);

  const relevantSimilarity = calculateCosineSimilarity(
    queryVector,
    relevantDocumentVector,
  );

  const irrelevantSimilarity = calculateCosineSimilarity(
    queryVector,
    irrelevantDocumentVector,
  );

  console.log(
    "Relevant document similarity:",
    relevantSimilarity.toFixed(6),
  );

  console.log(
    "Irrelevant document similarity:",
    irrelevantSimilarity.toFixed(6),
  );

  assert.ok(
    relevantSimilarity > irrelevantSimilarity,
    "Relevant document should rank higher than irrelevant document.",
  );

  console.log("PASS: Relevant document ranks higher.");

  // Experiment C: Multilingual semantic similarity.
  console.log("\nExperiment C: Multilingual semantic similarity");

  const multilingualDocuments = [
    "Customers can request a refund for eligible purchases.",
    "ग्राहक पात्र खरीदारी के लिए रिफंड का अनुरोध कर सकते हैं।",
    "PostgreSQL is a relational database management system.",
    "पोस्टग्रेएसक्यूएल एक रिलेशनल डेटाबेस मैनेजमेंट सिस्टम है।",
  ];

  const multilingualDocumentResult =
    await embeddingService.embedDocuments(multilingualDocuments);

  const multilingualQueries = [
    "How can a customer get their money back?",
    "ग्राहक अपने पैसे वापस कैसे प्राप्त कर सकता है?",
    "How can a customer get a refund?",
    "ग्राहक रिफंड कैसे प्राप्त कर सकता है?",
  ];

  const multilingualQueryResult =
    await embeddingService.embedQuery(multilingualQueries);

  assert.equal(multilingualDocumentResult.embeddings.length, 4);
  assert.equal(multilingualQueryResult.embeddings.length, 4);

  const testCases = [
    {
      name: "English query → English refund document",
      queryIndex: 0,
      relevantDocumentIndex: 0,
      irrelevantDocumentIndex: 2,
    },
    {
      name: "Hindi query → Hindi refund document",
      queryIndex: 1,
      relevantDocumentIndex: 1,
      irrelevantDocumentIndex: 3,
    },
    {
      name: "Hindi query → English refund document",
      queryIndex: 1,
      relevantDocumentIndex: 0,
      irrelevantDocumentIndex: 2,
    },
    {
      name: "English query → Hindi refund document",
      queryIndex: 0,
      relevantDocumentIndex: 1,
      irrelevantDocumentIndex: 3,
    },
  ];

  for (const testCase of testCases) {
    const query = multilingualQueryResult.embeddings[
      testCase.queryIndex
    ];

    const relevantDocument =
      multilingualDocumentResult.embeddings[
        testCase.relevantDocumentIndex
      ];

    const irrelevantDocument =
      multilingualDocumentResult.embeddings[
        testCase.irrelevantDocumentIndex
      ];

    assert.ok(query);
    assert.ok(relevantDocument);
    assert.ok(irrelevantDocument);

    const relevantScore = calculateCosineSimilarity(
      query,
      relevantDocument,
    );

    const irrelevantScore = calculateCosineSimilarity(
      query,
      irrelevantDocument,
    );

    console.log(`\n${testCase.name}`);
    console.log("Relevant similarity:", relevantScore.toFixed(6));
    console.log("Irrelevant similarity:", irrelevantScore.toFixed(6));

    assert.ok(
      relevantScore > irrelevantScore,
      `${testCase.name}: relevant document should rank higher.`,
    );

    console.log("PASS: Relevant document ranks higher.");
  }

  console.log("\nALL SEMANTIC QUALITY EXPERIMENTS PASSED");

  // Experiment D: Retrieval robustness.
  console.log("\nExperiment D: Retrieval robustness");

  const robustnessDocuments = [
    "Customers can request a refund for eligible purchases within 30 days.",
    "Approved refunds are returned to the customer's original payment method.",
    "Refund processing usually takes five to seven business days.",
    "Customers can reset their password using the password reset link sent by email.",
    "Customers can track their orders using the shipment tracking number.",
    "Orders can be cancelled before they are dispatched.",
    "Defective products may be returned for a replacement or refund.",
  ];

  const robustnessQueries = [
    {
      name: "Short query",
      query: "refund",
      relevant: [0, 1, 2, 6],
      negatives: [3, 4],
    },
    {
      name: "Paraphrased query",
      query: "I bought something and want my money back.",
      relevant: [0, 1, 2, 6],
      negatives: [3, 4],
    },
    {
      name: "Long natural-language query",
      query:
        "I purchased a product recently, but I am not satisfied with it. " +
        "I would like to know whether I can return it and receive my " +
        "payment back, including how the refund will be processed.",
      relevant: [0, 1, 2, 6],
      negatives: [3, 4],
    },
    {
      name: "Hard negative distinction",
      query: "How can I get my money back for a returned product?",
      relevant: [0, 1, 2, 6],
      negatives: [5],
    },
    {
      name: "Multiple relevant documents",
      query: "Explain the refund policy and refund processing.",
      relevant: [0, 1, 2, 6],
      negatives: [3, 4, 5],
    },
  ];

  const robustnessDocumentResult =
    await embeddingService.embedDocuments(robustnessDocuments);

  const robustnessQueryResult =
    await embeddingService.embedQuery(
      robustnessQueries.map((testCase) => testCase.query),
    );

  assert.equal(robustnessDocumentResult.embeddings.length, 7);
  assert.equal(robustnessQueryResult.embeddings.length, 5);

  for (let queryIndex = 0; queryIndex < robustnessQueries.length; queryIndex++) {
    const testCase = robustnessQueries[queryIndex];
    const queryVector = robustnessQueryResult.embeddings[queryIndex];

    assert.ok(testCase);
    assert.ok(queryVector);

    const scoredDocuments = robustnessDocumentResult.embeddings.map(
      (vector, documentIndex) => ({
        documentIndex,
        similarity: calculateCosineSimilarity(queryVector, vector),
      }),
    );

    scoredDocuments.sort(
      (a, b) => b.similarity - a.similarity,
    );

    const highestRelevant = Math.max(
      ...testCase.relevant.map(
        (index) => scoredDocuments.find(
          (item) => item.documentIndex === index,
        )!.similarity,
      ),
    );

    const highestNegative = Math.max(
      ...testCase.negatives.map(
        (index) => scoredDocuments.find(
          (item) => item.documentIndex === index,
        )!.similarity,
      ),
    );

    const topResult = scoredDocuments[0];

    assert.ok(topResult);

    console.log(`\n${testCase.name}`);
    console.log("Query:", testCase.query);
    console.log(
      "Highest relevant similarity:",
      highestRelevant.toFixed(6),
    );
    console.log(
      "Highest negative similarity:",
      highestNegative.toFixed(6),
    );
    console.log(
      "Top result document index:",
      topResult.documentIndex,
    );

    assert.ok(
      testCase.relevant.includes(topResult.documentIndex),
      `${testCase.name}: top result should be relevant.`,
    );

    assert.ok(
      highestRelevant > highestNegative,
      `${testCase.name}: relevant documents should score above negatives.`,
    );

    console.log("PASS: Relevant documents ranked above negatives.");
  }

  console.log("\nPASS: Retrieval robustness checks");

}

main().catch((error: unknown) => {
  console.error("\nSemantic quality experiment failed:", error);
  process.exitCode = 1;
});
