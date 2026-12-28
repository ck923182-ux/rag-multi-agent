import type { Agent, AgentResponse, AgentType } from "../agents/index.js";
import type { SearchEvidenceOutput } from "../search/index.js";

import {
  DEFAULT_AGENT_DEPENDENCIES,
  buildExecutionWaves,
} from "./dependency-planner.js";
import { OrchestratorService } from "./orchestrator.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeEvidence(): SearchEvidenceOutput {
  return {
    schemaVersion: "1.0",
    tenantId: "tenant-1",
    query: "return policy",
    generatedAt: "2026-12-28T15:00:00Z",
    items: [],
    citations: [],
    formattedContext: "",
    quality: {
      hasEvidence: false,
      isLowConfidence: true,
      overallConfidence: 0,
      topConfidence: 0,
      uniqueDocumentCount: 0,
      strategiesUsed: [],
      usedFallback: false,
      truncated: false,
      filteredByConfidence: 0,
    },
    metadata: {
      totalCandidatesEvaluated: 0,
      duplicatesRemoved: 0,
      deferredByDiversity: 0,
    },
  };
}

function testBuildsExpectedExecutionWaves(): void {
  console.log("\nTest: Builds topological waves for default Phase 6 dependencies");

  const waves = buildExecutionWaves(
    ["kb_tracking", "inventory", "customer_support", "product", "user_crm"],
    DEFAULT_AGENT_DEPENDENCIES,
  );

  assert(waves.length === 2, `Expected 2 waves, got ${waves.length}.`);
  assert(
    waves[0]!.join(",") === "customer_support,product,user_crm",
    `Unexpected wave 0: ${waves[0]!.join(",")}`,
  );
  assert(
    waves[1]!.join(",") === "kb_tracking,inventory",
    `Unexpected wave 1: ${waves[1]!.join(",")}`,
  );

  // Inactive dependency ignored when product is not selected.
  const single = buildExecutionWaves(["inventory"], DEFAULT_AGENT_DEPENDENCIES);
  assert(
    single.length === 1 && single[0]![0] === "inventory",
    "Expected inventory alone to run in wave 0.",
  );

  console.log("PASS: Builds topological waves for default Phase 6 dependencies");
}

function testCycleDetectionThrows(): void {
  console.log("\nTest: Detects circular dependencies and throws clear error");

  let errorMessage = "";
  try {
    buildExecutionWaves(["product", "inventory"], {
      product: ["inventory"],
      inventory: ["product"],
    });
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error);
  }

  assert(
    errorMessage.includes("Circular agent dependency"),
    `Expected circular dependency error, got: "${errorMessage}".`,
  );

  console.log("PASS: Detects circular dependencies and throws clear error");
}

async function testUpstreamContextHandoffAndOrdering(): Promise<void> {
  console.log("\nTest: Passes evidence to kb_tracking and productId to inventory");

  const timeline: string[] = [];
  let receivedEvidence: unknown;
  let receivedProductId: unknown;

  const mockEvidence = makeEvidence();

  const supportAgent: Agent = {
    type: "customer_support",
    async execute(request): Promise<AgentResponse> {
      timeline.push("start:customer_support");
      await new Promise((r) => setTimeout(r, 20));
      timeline.push("end:customer_support");
      return {
        agentType: "customer_support",
        status: "needs_fallback",
        tenantId: request.tenantId,
        query: request.query,
        data: null,
        evidence: mockEvidence,
        summary: "No evidence",
        confidence: 0,
        latencyMs: 20,
        warnings: [],
      };
    },
  };

  const trackingAgent: Agent = {
    type: "kb_tracking",
    async execute(request): Promise<AgentResponse> {
      timeline.push("start:kb_tracking");
      receivedEvidence = request.context?.["evidence"];
      return {
        agentType: "kb_tracking",
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: { recorded: true },
        summary: "Tracked unanswered query",
        confidence: 1,
        latencyMs: 1,
        warnings: [],
      };
    },
  };

  const productAgent: Agent = {
    type: "product",
    async execute(request): Promise<AgentResponse> {
      timeline.push("start:product");
      await new Promise((r) => setTimeout(r, 15));
      timeline.push("end:product");
      return {
        agentType: "product",
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: {
          products: [{ id: "prod-uuid-123" }],
        },
        summary: "Found ProBook",
        confidence: 0.95,
        latencyMs: 15,
        warnings: [],
      };
    },
  };

  const inventoryAgent: Agent = {
    type: "inventory",
    async execute(request): Promise<AgentResponse> {
      timeline.push("start:inventory");
      receivedProductId = request.context?.["productId"];
      return {
        agentType: "inventory",
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: { items: [] },
        summary: "Checked stock",
        confidence: 0.95,
        latencyMs: 1,
        warnings: [],
      };
    },
  };

  const orchestrator = new OrchestratorService(
    {
      customer_support: supportAgent,
      kb_tracking: trackingAgent,
      product: productAgent,
      inventory: inventoryAgent,
    },
    { executionMode: "parallel", enableDependencies: true },
  );

  // Deliberately list dependents BEFORE their dependencies.
  const targetAgents: AgentType[] = [
    "kb_tracking",
    "inventory",
    "customer_support",
    "product",
  ];

  const result = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Check ProBook price, stock, and return policy",
    targetAgents,
  });

  assert(result.status === "completed", `Expected completed, got ${result.status}.`);
  assert(result.executionWaves?.length === 2, "Expected 2 execution waves.");
  assert(
    receivedEvidence === mockEvidence,
    "Expected kb_tracking to receive customer_support evidence automatically.",
  );
  assert(
    receivedProductId === "prod-uuid-123",
    `Expected inventory to receive productId=prod-uuid-123, got ${String(receivedProductId)}.`,
  );
  assert(
    timeline.indexOf("end:customer_support") <
      timeline.indexOf("start:kb_tracking"),
    "Expected kb_tracking to start only after customer_support finished.",
  );
  assert(
    timeline.indexOf("end:product") < timeline.indexOf("start:inventory"),
    "Expected inventory to start only after product finished.",
  );
  assert(
    result.stepResults.map((s) => s.agentType).join(",") ===
      targetAgents.join(","),
    "Expected stepResults ordered to match selectedAgents.",
  );

  console.log("PASS: Passes evidence to kb_tracking and productId to inventory");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 7.4 Dependencies Unit Tests ===");
  testBuildsExpectedExecutionWaves();
  testCycleDetectionThrows();
  await testUpstreamContextHandoffAndOrdering();
  console.log("\nALL PHASE 7.4 DEPENDENCIES TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
