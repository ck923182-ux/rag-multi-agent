import { queryClassifierService } from "./query-classifier.service.js";
import { StrategySelectorService } from "./strategy-selector.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function testExactLookupSelection(): Promise<void> {
  console.log("\nTest: Exact lookup selects exact profile (and hybrid_rrf for mixed question)");

  const selector = new StrategySelectorService();

  const pureId = await queryClassifierService.classify("ORD-12345");
  const purePlan = selector.select(pureId);
  assert(purePlan.profile === "exact", "Expected exact profile for pure order ID.");
  assert(purePlan.fallbackProfile === "keyword", "Expected keyword fallback.");
  assert(!purePlan.enableQueryExpansion, "Exact lookup should disable expansion.");
  assert(!purePlan.wasOverridden, "Expected wasOverridden=false.");

  const mixed = await queryClassifierService.classify(
    "Where is my package ORD-98765?",
  );
  const mixedPlan = selector.select(mixed);
  assert(
    mixedPlan.profile === "hybrid_rrf",
    "Mixed question with identifier should upgrade to hybrid_rrf.",
  );
  assert(mixedPlan.enableReranking, "Mixed query plan should enable reranking.");

  console.log("PASS: Exact lookup selects exact profile (and hybrid_rrf for mixed question)");
}

async function testTypoSelection(): Promise<void> {
  console.log("\nTest: Typo query selects hybrid_rrf with lowered fuzzy threshold");

  const selector = new StrategySelectorService();
  const classification = await queryClassifierService.classify("refnd polcy");
  const plan = selector.select(classification);

  assert(plan.profile === "hybrid_rrf", "Expected hybrid_rrf for typo query.");
  assert(plan.fallbackProfile === "fuzzy", "Expected fuzzy fallback.");
  assert(!plan.enableQueryExpansion, "Should not expand typo queries.");
  assert(plan.fuzzyThreshold === 0.25, "Expected lowered fuzzyThreshold=0.25.");

  console.log("PASS: Typo query selects hybrid_rrf with lowered fuzzy threshold");
}

async function testKeywordSelection(): Promise<void> {
  console.log("\nTest: Keyword query selects keyword profile; low confidence widens");

  const selector = new StrategySelectorService();

  const domainKeyword = await queryClassifierService.classify("refund policy");
  const domainPlan = selector.select(domainKeyword);
  assert(domainPlan.profile === "keyword", "Expected keyword profile for domain keyword.");
  assert(domainPlan.strategies.includes("fts"), "Expected FTS strategy.");

  const genericKeyword = await queryClassifierService.classify("alpha beta");
  const genericPlan = selector.select(genericKeyword);
  assert(
    genericPlan.profile === "hybrid_rrf",
    "Expected low-confidence keyword query to widen to hybrid_rrf.",
  );

  console.log("PASS: Keyword query selects keyword profile; low confidence widens");
}

async function testSemanticAndMultiIntentSelection(): Promise<void> {
  console.log("\nTest: Semantic and multi-intent queries select production_default");

  const selector = new StrategySelectorService();

  const semantic = await queryClassifierService.classify(
    "How do I get my money back?",
  );
  const semanticPlan = selector.select(semantic);
  assert(
    semanticPlan.profile === "production_default",
    "Expected production_default for semantic question.",
  );
  assert(semanticPlan.maxExpansions === 2, "Expected maxExpansions=2.");

  const multi = await queryClassifierService.classify(
    "How do I cancel my order? What is the refund timeline?",
  );
  const multiPlan = selector.select(multi);
  assert(
    multiPlan.profile === "production_default",
    "Expected production_default for multi_intent query.",
  );
  assert(multiPlan.maxExpansions === 3, "Expected maxExpansions=3 for multi-intent.");

  console.log("PASS: Semantic and multi-intent queries select production_default");
}

async function testOverridesAndValidation(): Promise<void> {
  console.log("\nTest: Explicit overrides, policy flags, and validation");

  const selector = new StrategySelectorService();
  const classification = await queryClassifierService.classify(
    "How do I return an item?",
  );

  const overridden = selector.select(classification, {
    preferredProfile: "fuzzy",
  });
  assert(overridden.profile === "fuzzy", "Expected preferredProfile override.");
  assert(overridden.wasOverridden === true, "Expected wasOverridden=true.");

  const restricted = selector.select(classification, {
    allowQueryExpansion: false,
    allowReranking: false,
    fuzzyThreshold: 0.45,
  });
  assert(!restricted.enableQueryExpansion, "Expected expansion disabled by option.");
  assert(!restricted.enableReranking, "Expected reranking disabled by option.");
  assert(restricted.fuzzyThreshold === 0.45, "Expected fuzzyThreshold override.");

  let threw = false;
  try {
    selector.select(classification, { fuzzyThreshold: 1.5 });
  } catch {
    threw = true;
  }
  assert(threw, "Expected error for invalid fuzzyThreshold.");

  console.log("PASS: Explicit overrides, policy flags, and validation");
}

async function runStrategySelectorTests(): Promise<void> {
  console.log("\n=== Phase 5.3 Strategy Selection Unit Tests ===");
  await testExactLookupSelection();
  await testTypoSelection();
  await testKeywordSelection();
  await testSemanticAndMultiIntentSelection();
  await testOverridesAndValidation();
  console.log("\nALL PHASE 5.3 STRATEGY SELECTION TESTS PASSED");
}

await runStrategySelectorTests();
