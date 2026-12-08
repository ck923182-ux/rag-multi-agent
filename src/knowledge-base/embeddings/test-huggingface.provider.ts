import assert from "node:assert/strict";

import { HuggingFaceEmbeddingProvider } from "./providers/huggingface.provider.js";

const originalFetch = globalThis.fetch;

const capturedRequests: Array<{
  url: string;
  init?: RequestInit;
}> = [];

function createMockEmbeddingResponse(count: number): number[][] {
  return Array.from({ length: count }, () => Array(384).fill(0.1));
}

async function testHuggingFaceProvider(): Promise<void> {
  const provider = new HuggingFaceEmbeddingProvider("test-token");

  try {
    // Mock successful Hugging Face response.
    globalThis.fetch = async (input, init) => {
      capturedRequests.push({
        url: String(input),
        ...(init !== undefined ? { init } : {}),
      });
      return new Response(JSON.stringify(createMockEmbeddingResponse(1)), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      });
    };

    // Test document prefix.
    const documentResult = await provider.embed({
      texts: ["RAG combines retrieval with generation."],
      task: "document",
    });

    const documentRequest = capturedRequests[0];

    assert.ok(documentRequest);

    const documentBody = JSON.parse(String(documentRequest.init?.body)) as {
      inputs: string[];
    };

    assert.equal(
      documentBody.inputs[0],
      "passage: RAG combines retrieval with generation.",
    );

    assert.equal(documentResult.embeddings[0]?.length, 384);

    console.log("PASS: Document prefix");
    console.log("PASS: Document embedding dimensions");

    // Test query prefix.
    const queryResult = await provider.embed({
      texts: ["What is RAG?"],
      task: "query",
    });

    const queryRequest = capturedRequests[1];

    assert.ok(queryRequest);

    const queryBody = JSON.parse(String(queryRequest.init?.body)) as {
      inputs: string[];
    };

    assert.equal(queryBody.inputs[0], "query: What is RAG?");

    assert.equal(queryResult.embeddings[0]?.length, 384);

    console.log("PASS: Query prefix");
    console.log("PASS: Query embedding dimensions");

    // Test API URL and authorization header.
    assert.equal(
      documentRequest.url,
      "https://router.huggingface.co/hf-inference/models/intfloat/multilingual-e5-small",
    );

    assert.equal(
      new Headers(documentRequest.init?.headers).get("Authorization"),
      "Bearer test-token",
    );

    console.log("PASS: API URL");
    console.log("PASS: Authorization header");

    // Test invalid embedding dimensions.
    globalThis.fetch = async () =>
      new Response(JSON.stringify([Array(100).fill(0.1)]), { status: 200 });

    await assert.rejects(
      () =>
        provider.embed({
          texts: ["Invalid dimensions"],
          task: "document",
        }),
      /expected 384 finite numbers/,
    );

    console.log("PASS: Invalid dimensions rejected");

    // Test failed API response.
    globalThis.fetch = async () =>
      new Response("Service unavailable", { status: 503 });

    await assert.rejects(
      () =>
        provider.embed({
          texts: ["API error test"],
          task: "document",
        }),
      /request failed \(503\)/,
    );

    console.log("PASS: API error handling");

    console.log("\nAll Hugging Face provider tests passed.");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

testHuggingFaceProvider().catch((error: unknown) => {
  console.error("Hugging Face provider tests failed:", error);
  process.exitCode = 1;
});
