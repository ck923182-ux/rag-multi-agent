import {
  QueryClassifierService,
  RuleBasedQueryClassifier,
} from "./query-classifier.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function testExactLookupClassification(): Promise<void> {
  console.log("\nTest: Exact lookup classification (IDs and quotes)");

  const service = new QueryClassifierService();

  const orderQuery = await service.classify("ORD-12345");
  assert(
    orderQuery.primaryIntent === "exact_lookup",
    `Expected exact_lookup for ORD-12345, got ${orderQuery.primaryIntent}.`,
  );
  assert(
    orderQuery.signals.hasIdentifierPattern,
    "Expected hasIdentifierPattern=true.",
  );

  const uuidQuery = await service.classify(
    "550e8400-e29b-41d4-a716-446655440000",
  );
  assert(
    uuidQuery.primaryIntent === "exact_lookup",
    "Expected exact_lookup for UUID query.",
  );

  const quotedQuery = await service.classify('"30-day money back guarantee"');
  assert(
    quotedQuery.primaryIntent === "exact_lookup",
    "Expected exact_lookup for quoted phrase.",
  );
  assert(quotedQuery.signals.hasQuotes, "Expected hasQuotes=true.");

  console.log("PASS: Exact lookup classification (IDs and quotes)");
}

async function testKeywordClassification(): Promise<void> {
  console.log("\nTest: Keyword classification");

  const service = new QueryClassifierService();
  const result = await service.classify("refund policy");

  assert(
    result.primaryIntent === "keyword",
    `Expected keyword, got ${result.primaryIntent}.`,
  );
  assert(result.signals.tokenCount === 2, "Expected tokenCount=2.");
  assert(
    result.signals.matchedDomainTerms.includes("refund"),
    "Expected 'refund' in matchedDomainTerms.",
  );
  assert(
    result.confidence > 0 && result.confidence <= 1,
    "Expected confidence in (0, 1].",
  );

  console.log("PASS: Keyword classification");
}

async function testTypoSuspectedClassification(): Promise<void> {
  console.log("\nTest: Typo suspected classification");

  const service = new QueryClassifierService();

  const typo1 = await service.classify("refnd polcy");
  assert(
    typo1.primaryIntent === "typo_suspected",
    `Expected typo_suspected for 'refnd polcy', got ${typo1.primaryIntent}.`,
  );
  assert(
    typo1.signals.suspectedTypoTerms.includes("refnd"),
    "Expected 'refnd' to be flagged as suspected typo.",
  );

  const repeated = await service.classify("shiiiipping delay");
  assert(
    repeated.primaryIntent === "typo_suspected",
    "Expected typo_suspected for repeated character noise.",
  );

  console.log("PASS: Typo suspected classification");
}

async function testSemanticQuestionClassification(): Promise<void> {
  console.log("\nTest: Semantic question classification");

  const service = new QueryClassifierService();

  const question = await service.classify("How do I get my money back?");
  assert(
    question.primaryIntent === "semantic_question",
    `Expected semantic_question, got ${question.primaryIntent}.`,
  );
  assert(question.signals.hasQuestionMark, "Expected hasQuestionMark=true.");
  assert(
    question.signals.startsWithQuestionWord,
    "Expected startsWithQuestionWord=true.",
  );

  const longPhrase = await service.classify(
    "steps required for international package customs clearance delays",
  );
  assert(
    longPhrase.primaryIntent === "semantic_question",
    "Expected longer descriptive phrase to classify as semantic_question.",
  );

  console.log("PASS: Semantic question classification");
}

async function testMultiIntentAndSecondaryIntents(): Promise<void> {
  console.log("\nTest: Multi-intent and secondary intents");

  const service = new QueryClassifierService();

  const multi = await service.classify(
    "How do I cancel my order? What is the refund timeline?",
  );
  assert(
    multi.primaryIntent === "multi_intent",
    `Expected multi_intent, got ${multi.primaryIntent}.`,
  );
  assert(
    multi.secondaryIntents.includes("semantic_question"),
    "Expected semantic_question as secondary intent.",
  );

  const mixed = await service.classify("Where is my package ORD-98765?");
  assert(
    mixed.primaryIntent === "exact_lookup",
    "Expected identifier to trigger exact_lookup primary intent.",
  );
  assert(
    mixed.secondaryIntents.includes("semantic_question"),
    "Expected semantic_question secondary intent on question with order ID.",
  );

  console.log("PASS: Multi-intent and secondary intents");
}

async function testCustomDomainVocabularyAndValidation(): Promise<void> {
  console.log("\nTest: Custom domain vocabulary and validation");

  const classifier = new RuleBasedQueryClassifier(["onboarding"]);
  const result = await classifier.classify("onbording checklist");

  assert(
    result.primaryIntent === "typo_suspected",
    "Expected custom domain vocabulary typo to be flagged.",
  );

  let threw = false;
  try {
    await classifier.classify("   ");
  } catch {
    threw = true;
  }
  assert(threw, "Expected error for blank query.");

  console.log("PASS: Custom domain vocabulary and validation");
}

async function runQueryClassifierTests(): Promise<void> {
  console.log("\n=== Phase 5.2 Query Classification Unit Tests ===");
  await testExactLookupClassification();
  await testKeywordClassification();
  await testTypoSuspectedClassification();
  await testSemanticQuestionClassification();
  await testMultiIntentAndSecondaryIntents();
  await testCustomDomainVocabularyAndValidation();
  console.log("\nALL PHASE 5.2 QUERY CLASSIFICATION TESTS PASSED");
}

await runQueryClassifierTests();
