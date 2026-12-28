import {
  QueryExpansionService,
  RuleBasedQueryExpander,
} from "./query-expansion.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function testConversationalKeywordAndSynonymExpansion(): Promise<void> {
  console.log("\nTest: Conversational query produces keyword and synonym variants");

  const service = new QueryExpansionService();
  const result = await service.expand("How do I get a refund on my order?", {
    maxExpansions: 4,
  });

  assert(
    result.expandedQueries[0]?.reason === "original" &&
      result.expandedQueries[0].weight === 1.0,
    "Original query must always appear first with weight 1.0.",
  );
  assert(
    result.expandedQueries.length <= 5,
    "Should respect maxExpansions=4 (plus original).",
  );
  assert(
    result.expandedQueries.some(
      (q) => q.reason === "keyword" && q.text === "refund order",
    ),
    "Expected stopword-stripped keyword variant 'refund order'.",
  );
  assert(
    result.expandedQueries.some((q) => q.reason === "synonym"),
    "Expected at least one synonym expansion.",
  );
  assert(
    "refund" in result.matchedSynonyms,
    "Expected matchedSynonyms to include 'refund'.",
  );

  console.log("PASS: Conversational query produces keyword and synonym variants");
}

async function testCustomSynonymsAndDeduplication(): Promise<void> {
  console.log("\nTest: Custom synonyms and deduplication");

  const expander = new RuleBasedQueryExpander({
    sla: ["service level agreement", "response time"],
  });

  const result = await expander.expand("sla policy", { maxExpansions: 3 });

  assert(
    result.expandedQueries.some((q) =>
      q.text.includes("service level agreement"),
    ),
    "Expected custom synonym to be included.",
  );

  const uniqueTexts = new Set(
    result.expandedQueries.map((q) => q.text.toLowerCase()),
  );
  assert(
    uniqueTexts.size === result.expandedQueries.length,
    "Expanded queries must be deduplicated.",
  );

  console.log("PASS: Custom synonyms and deduplication");
}

async function testZeroExpansionsAndValidation(): Promise<void> {
  console.log("\nTest: Zero expansions and input validation");

  const service = new QueryExpansionService();

  const onlyOriginal = await service.expand("refund policy", {
    maxExpansions: 0,
  });
  assert(
    onlyOriginal.expandedQueries.length === 1,
    "maxExpansions=0 should return only the original query.",
  );

  let threwBlank = false;
  try {
    await service.expand("   ");
  } catch {
    threwBlank = true;
  }
  assert(threwBlank, "Expected error for blank query.");

  let threwInvalidMax = false;
  try {
    await service.expand("refund", { maxExpansions: 11 });
  } catch {
    threwInvalidMax = true;
  }
  assert(threwInvalidMax, "Expected error when maxExpansions > 10.");

  console.log("PASS: Zero expansions and input validation");
}

async function runQueryExpansionTests(): Promise<void> {
  console.log("\n=== Query Expansion Unit Tests ===");
  await testConversationalKeywordAndSynonymExpansion();
  await testCustomSynonymsAndDeduplication();
  await testZeroExpansionsAndValidation();
  console.log("\nALL QUERY EXPANSION TESTS PASSED");
}

await runQueryExpansionTests();
