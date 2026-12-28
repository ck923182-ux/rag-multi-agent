import type { SearchEvidenceOutput } from "../search/index.js";

import {
  InMemoryKbTrackingEventSink,
  KbTrackingAgent,
} from "./kb-tracking.agent.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeEvidence(
  overrides: {
    hasEvidence?: boolean;
    isLowConfidence?: boolean;
    usedFallback?: boolean;
    overallConfidence?: number;
    truncated?: boolean;
    chunkIds?: string[];
  } = {},
): SearchEvidenceOutput {
  const chunkIds = overrides.chunkIds ?? ["c1"];
  const hasEvidence = overrides.hasEvidence ?? chunkIds.length > 0;
  const confidence = overrides.overallConfidence ?? (hasEvidence ? 0.85 : 0);

  return {
    schemaVersion: "1.0",
    tenantId: "tenant-1",
    query: "How do I return a laptop?",
    generatedAt: "2026-12-28T14:00:00Z",
    items: hasEvidence
      ? chunkIds.map((chunkId, idx) => ({
          citationId: `S${idx + 1}`,
          citationLabel: `[S${idx + 1}] Policy`,
          rank: idx + 1,
          chunkId,
          documentId: `doc-${idx + 1}`,
          versionId: `ver-${idx + 1}`,
          chunkIndex: 0,
          content: "Policy content",
          excerpt: "Policy content",
          tokenCount: 4,
          score: confidence,
          confidence,
          matchedBy: ["semantic", "fts"],
          matchedQueries: ["return laptop"],
          source: {
            documentTitle: "Policy",
            sourceType: "markdown",
            sourceUrl: null,
          },
        }))
      : [],
    citations: [],
    formattedContext: hasEvidence ? "[S1] Policy content" : "",
    quality: {
      hasEvidence,
      isLowConfidence: overrides.isLowConfidence ?? !hasEvidence,
      overallConfidence: confidence,
      topConfidence: confidence,
      uniqueDocumentCount: hasEvidence ? chunkIds.length : 0,
      strategiesUsed: hasEvidence ? ["semantic", "fts"] : [],
      usedFallback: overrides.usedFallback ?? false,
      truncated: overrides.truncated ?? false,
      filteredByConfidence: 0,
    },
    metadata: {
      intent: "semantic_question",
      executedProfile: "production_default",
      totalCandidatesEvaluated: chunkIds.length,
      duplicatesRemoved: 0,
      deferredByDiversity: 0,
      agentId: "cs-agent",
      agentRunId: "run-42",
    },
  };
}

async function testTracksUnansweredQuery(): Promise<void> {
  console.log("\nTest: Unanswered query records action_required event");

  const sink = new InMemoryKbTrackingEventSink();
  const agent = new KbTrackingAgent(sink);

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Do you sell spaceships?",
    context: {
      evidence: makeEvidence({
        hasEvidence: false,
        isLowConfidence: true,
        overallConfidence: 0,
        chunkIds: [],
      }),
    },
  });

  assert(response.agentType === "kb_tracking", "Expected kb_tracking agentType.");
  assert(response.status === "completed", "Expected completed status.");
  assert(response.data?.recorded === true, "Expected recorded=true.");
  assert(response.data?.eventType === "unanswered_query", "Expected unanswered_query.");
  assert(response.data?.severity === "action_required", "Expected action_required.");
  assert(sink.getEvents("tenant-1").length === 1, "Expected 1 stored event.");
  assert(sink.getEvents("tenant-2").length === 0, "Expected tenant-isolated sink filtering.");
  assert(
    sink.getEvents("tenant-1")[0]?.agentId === "cs-agent" &&
      sink.getEvents("tenant-1")[0]?.agentRunId === "run-42",
    "Expected metadata agentId/agentRunId propagated.",
  );

  console.log("PASS: Unanswered query records action_required event");
}

async function testTracksLowConfidenceAndFallbackUsed(): Promise<void> {
  console.log("\nTest: Low confidence and fallback_used emit warning events");

  const sink = new InMemoryKbTrackingEventSink();
  const agent = new KbTrackingAgent(sink);

  const low = await agent.execute({
    tenantId: "tenant-1",
    query: "Ambiguous return question",
    context: {
      evidence: makeEvidence({
        hasEvidence: true,
        isLowConfidence: true,
        overallConfidence: 0.32,
      }),
    },
  });
  assert(low.data?.eventType === "low_confidence_query", "Expected low_confidence_query.");
  assert(low.data?.severity === "warning", "Expected warning severity.");
  assert(low.data?.recorded === true, "Expected recorded=true.");

  const fallback = await agent.execute({
    tenantId: "tenant-1",
    query: "Fallback query",
    context: {
      evidence: makeEvidence({
        hasEvidence: true,
        isLowConfidence: false,
        usedFallback: true,
        overallConfidence: 0.75,
        truncated: true,
      }),
    },
  });
  assert(fallback.data?.eventType === "fallback_used", "Expected fallback_used.");
  assert(fallback.data?.severity === "warning", "Expected warning severity.");
  assert(
    fallback.data?.reasons.some((r) => r.includes("truncated")),
    "Expected truncation reason noted.",
  );
  assert(sink.getEvents("tenant-1").length === 2, "Expected 2 recorded events.");

  console.log("PASS: Low confidence and fallback_used emit warning events");
}

async function testCoveredQueryBehavior(): Promise<void> {
  console.log("\nTest: Covered query skipped by default, recorded when opted in");

  const sink = new InMemoryKbTrackingEventSink();
  const defaultAgent = new KbTrackingAgent(sink);

  const skipped = await defaultAgent.execute({
    tenantId: "tenant-1",
    query: "What is the warranty?",
    context: { evidence: makeEvidence() },
  });
  assert(skipped.data?.eventType === "covered_query", "Expected covered_query.");
  assert(skipped.data?.recorded === false, "Expected recorded=false by default.");
  assert(skipped.data?.event === null, "Expected event=null when skipped.");
  assert(sink.getEvents().length === 0, "Expected 0 events in sink.");

  const optedInAgent = new KbTrackingAgent(sink, {
    recordCoveredQueries: true,
  });
  const recorded = await optedInAgent.execute({
    tenantId: "tenant-1",
    query: "What is the warranty?",
    context: { evidence: makeEvidence() },
  });
  assert(recorded.data?.recorded === true, "Expected recorded=true when opted in.");
  assert(sink.getEvents().length === 1, "Expected 1 event in sink.");

  console.log("PASS: Covered query skipped by default, recorded when opted in");
}

async function testMissingEvidenceReturnsNeedsFallback(): Promise<void> {
  console.log("\nTest: Missing context.evidence returns needs_fallback");

  const agent = new KbTrackingAgent(new InMemoryKbTrackingEventSink());
  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "No evidence attached",
  });

  assert(response.status === "needs_fallback", "Expected needs_fallback.");
  assert(response.data === null, "Expected data=null.");
  assert(response.warnings.length > 0, "Expected warning.");

  console.log("PASS: Missing context.evidence returns needs_fallback");
}

async function testSinkErrorReturnsFailed(): Promise<void> {
  console.log("\nTest: Sink error returns failed cleanly");

  const agent = new KbTrackingAgent({
    async record() {
      throw new Error("Event store unavailable");
    },
  });

  const response = await agent.execute({
    tenantId: "tenant-1",
    query: "Missing info",
    context: {
      evidence: makeEvidence({
        hasEvidence: false,
        isLowConfidence: true,
        chunkIds: [],
      }),
    },
  });

  assert(response.status === "failed", "Expected failed status.");
  assert(response.data === null, "Expected data=null.");
  assert(response.error === "Event store unavailable", "Expected error message preserved.");

  console.log("PASS: Sink error returns failed cleanly");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Request and sink validation");

  const agent = new KbTrackingAgent(new InMemoryKbTrackingEventSink());

  let threwTenant = false;
  try {
    await agent.execute({ tenantId: "  ", query: "q" });
  } catch {
    threwTenant = true;
  }
  assert(threwTenant, "Expected error for blank tenantId.");

  let threwSink = false;
  try {
    new InMemoryKbTrackingEventSink(0);
  } catch {
    threwSink = true;
  }
  assert(threwSink, "Expected error for maxEvents < 1.");

  console.log("PASS: Request and sink validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 6.5 KB Tracking Agent Unit Tests ===");
  await testTracksUnansweredQuery();
  await testTracksLowConfidenceAndFallbackUsed();
  await testCoveredQueryBehavior();
  await testMissingEvidenceReturnsNeedsFallback();
  await testSinkErrorReturnsFailed();
  await testValidation();
  console.log("\nALL PHASE 6.5 KB TRACKING AGENT TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
