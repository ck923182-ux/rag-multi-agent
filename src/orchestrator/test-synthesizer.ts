import type { Agent, AgentResponse } from "../agents/index.js";
import type { SearchEvidenceOutput } from "../search/index.js";

import { OrchestratorService } from "./orchestrator.service.js";
import { SynthesizerService } from "./synthesizer.service.js";
import type { OrchestratorOutput } from "./orchestrator.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeEvidence(
  chunkId: string,
  hasEvidence = true,
  isLowConfidence = false,
): SearchEvidenceOutput {
  return {
    schemaVersion: "1.0",
    tenantId: "tenant-1",
    query: "Track order ORD-1001 and return policy",
    generatedAt: "2026-12-28T16:00:00Z",
    items: hasEvidence
      ? [
          {
            citationId: "S1",
            citationLabel: "[S1] Return Policy",
            rank: 1,
            chunkId,
            documentId: "doc-returns",
            versionId: "ver-1",
            chunkIndex: 0,
            content: "Unopened laptops can be returned within 7 days.",
            excerpt: "Unopened laptops can be returned within 7 days.",
            tokenCount: 9,
            score: 0.91,
            confidence: isLowConfidence ? 0.3 : 0.88,
            matchedBy: ["semantic", "fts"],
            matchedQueries: ["return policy"],
            source: {
              documentTitle: "Return Policy",
              sourceType: "markdown",
              sourceUrl: "https://example.com/returns",
            },
          },
        ]
      : [],
    citations: hasEvidence
      ? [
          {
            citationId: "S1",
            chunkId,
            documentId: "doc-returns",
            versionId: "ver-1",
            documentTitle: "Return Policy",
            sourceType: "markdown",
            sourceUrl: "https://example.com/returns",
            chunkIndex: 0,
            confidence: isLowConfidence ? 0.3 : 0.88,
          },
        ]
      : [],
    formattedContext: hasEvidence ? "[S1] Unopened laptops can be returned within 7 days." : "",
    quality: {
      hasEvidence,
      isLowConfidence,
      overallConfidence: hasEvidence ? (isLowConfidence ? 0.3 : 0.88) : 0,
      topConfidence: hasEvidence ? (isLowConfidence ? 0.3 : 0.88) : 0,
      uniqueDocumentCount: hasEvidence ? 1 : 0,
      strategiesUsed: hasEvidence ? ["semantic", "fts"] : [],
      usedFallback: false,
      truncated: false,
      filteredByConfidence: 0,
    },
    metadata: {
      totalCandidatesEvaluated: hasEvidence ? 1 : 0,
      duplicatesRemoved: 0,
      deferredByDiversity: 0,
    },
  };
}

async function testFullEndToEndPipelineWithSynthesis(): Promise<void> {
  console.log("\nTest: Full Phase 7 pipeline (route -> waves -> parallel -> synthesize)");

  const evidence = makeEvidence("chunk-returns-1");

  const crmAgent: Agent = {
    type: "user_crm",
    async execute(request): Promise<AgentResponse> {
      return {
        agentType: "user_crm",
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: { orders: [] },
        summary: "Found order ORD-1001 for Priya Sharma: status=shipped.",
        confidence: 0.98,
        latencyMs: 5,
        warnings: [],
      };
    },
  };

  const supportAgent: Agent = {
    type: "customer_support",
    async execute(request): Promise<AgentResponse> {
      return {
        agentType: "customer_support",
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: { evidence },
        evidence,
        summary: "Found 1 grounded evidence item(s) across 1 document(s).",
        confidence: 0.88,
        latencyMs: 10,
        warnings: [],
      };
    },
  };

  const trackingAgent: Agent = {
    type: "kb_tracking",
    async execute(request): Promise<AgentResponse> {
      assert(
        request.context?.["evidence"] === evidence,
        "Expected evidence handoff to kb_tracking.",
      );
      return {
        agentType: "kb_tracking",
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: {
          recorded: false,
          eventType: "covered_query",
          severity: "info",
          event: null,
          reasons: ["Covered"],
        },
        summary: "Evaluated query as covered_query.",
        confidence: 1,
        latencyMs: 1,
        warnings: [],
      };
    },
  };

  const orchestrator = new OrchestratorService(
    {
      user_crm: crmAgent,
      customer_support: supportAgent,
      kb_tracking: trackingAgent,
    },
    {
      enableRouting: true,
      executionMode: "parallel",
      enableDependencies: true,
      enableSynthesis: true,
    },
  );

  const output = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Track order ORD-1001 and return policy",
  });

  assert(output.status === "completed", `Expected completed, got ${output.status}.`);
  assert(output.executionWaves?.length === 2, "Expected 2 execution waves.");
  assert(output.synthesized !== undefined, "Expected synthesized response.");
  assert(
    output.synthesized!.answer.includes("## Customer & Order Details") &&
      output.synthesized!.answer.includes("## Knowledge Base Support") &&
      output.synthesized!.answer.includes("[S1] Return Policy"),
    "Expected synthesized answer to contain ordered sections and citation excerpts.",
  );
  assert(
    !output.synthesized!.answer.includes("## KB Coverage Tracking"),
    "Expected internal kb_tracking section excluded from user-facing answer.",
  );
  assert(
    output.synthesized!.citations.length === 1 &&
      output.synthesized!.citations[0]?.chunkId === "chunk-returns-1",
    "Expected deduplicated citations.",
  );
  assert(output.synthesized!.needsHumanReview === false, "Expected needsHumanReview=false.");
  assert(output.synthesized!.overallConfidence === 0.93, `Expected avg (0.98+0.88)/2=0.93, got ${output.synthesized!.overallConfidence}.`);

  console.log("PASS: Full Phase 7 pipeline (route -> waves -> parallel -> synthesize)");
}

async function testNeedsHumanReviewAndFailedSynthesis(): Promise<void> {
  console.log("\nTest: Flags needsHumanReview on unanswered/low-confidence/failed outputs");

  const synthesizer = new SynthesizerService();

  const emptyEvidenceOutput: OrchestratorOutput = {
    requestId: "r1",
    tenantId: "tenant-1",
    query: "Do you sell spaceships?",
    status: "completed",
    executionMode: "parallel",
    selectedAgents: ["customer_support", "kb_tracking"],
    stepResults: [
      {
        agentType: "customer_support",
        status: "needs_fallback",
        durationMs: 5,
        response: {
          agentType: "customer_support",
          status: "needs_fallback",
          tenantId: "tenant-1",
          query: "Do you sell spaceships?",
          data: null,
          evidence: makeEvidence("none", false, true),
          summary: "No relevant knowledge base evidence found.",
          confidence: 0,
          latencyMs: 5,
          warnings: [],
        },
      },
      {
        agentType: "kb_tracking",
        status: "completed",
        durationMs: 1,
        response: {
          agentType: "kb_tracking",
          status: "completed",
          tenantId: "tenant-1",
          query: "Do you sell spaceships?",
          data: {
            recorded: true,
            eventType: "unanswered_query",
            severity: "action_required",
            event: null,
            reasons: [],
          },
          summary: "Recorded unanswered_query.",
          confidence: 1,
          latencyMs: 1,
          warnings: [],
        },
      },
    ],
    totalLatencyMs: 6,
    warnings: [],
    errors: [],
  };

  const unanswered = await synthesizer.synthesize(emptyEvidenceOutput);
  assert(unanswered.needsHumanReview === true, "Expected needsHumanReview=true.");
  assert(unanswered.hasKnowledgeEvidence === false, "Expected hasKnowledgeEvidence=false.");

  const failedOutput: OrchestratorOutput = {
    requestId: "r2",
    tenantId: "tenant-1",
    query: "Anything",
    status: "failed",
    executionMode: "sequential",
    selectedAgents: ["product"],
    stepResults: [
      {
        agentType: "product",
        status: "failed",
        durationMs: 2,
        response: {
          agentType: "product",
          status: "failed",
          tenantId: "tenant-1",
          query: "Anything",
          data: null,
          summary: "Failed",
          confidence: 0,
          latencyMs: 2,
          warnings: [],
          error: "DB offline",
        },
      },
    ],
    totalLatencyMs: 2,
    warnings: [],
    errors: ["[product] DB offline"],
  };

  const failed = await synthesizer.synthesize(failedOutput);
  assert(failed.needsHumanReview === true, "Expected needsHumanReview=true on failure.");
  assert(failed.answer.includes("DB offline"), "Expected error details in failed answer.");

  console.log("PASS: Flags needsHumanReview on unanswered/low-confidence/failed outputs");
}

async function testNoAgentsSynthesis(): Promise<void> {
  console.log("\nTest: Handles no_agents output gracefully");

  const synthesizer = new SynthesizerService();
  const result = await synthesizer.synthesize({
    requestId: "r3",
    tenantId: "tenant-1",
    query: "Hello",
    status: "no_agents",
    executionMode: "sequential",
    selectedAgents: [],
    stepResults: [],
    totalLatencyMs: 0,
    warnings: [],
    errors: [],
  });

  assert(result.needsHumanReview === true, "Expected needsHumanReview=true.");
  assert(result.overallConfidence === 0, "Expected confidence=0.");
  assert(result.answer.includes("No agents"), "Expected friendly no-agents message.");

  console.log("PASS: Handles no_agents output gracefully");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 7.5 Synthesizer Unit Tests ===");
  await testFullEndToEndPipelineWithSynthesis();
  await testNeedsHumanReviewAndFailedSynthesis();
  await testNoAgentsSynthesis();
  console.log("\nALL PHASE 7.5 SYNTHESIZER TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
