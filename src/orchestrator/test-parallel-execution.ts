import type { Agent, AgentResponse, AgentType } from "../agents/index.js";

import { OrchestratorService } from "./orchestrator.service.js";
import { executeInParallel } from "./parallel-executor.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeDelayedAgent(
  type: AgentType,
  delayMs: number,
  options: { throwError?: string; warning?: string } = {},
): Agent {
  return {
    type,
    async execute(request): Promise<AgentResponse> {
      await delay(delayMs);

      if (options.throwError) {
        throw new Error(options.throwError);
      }

      return {
        agentType: type,
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: { delayMs },
        summary: `${type} finished`,
        confidence: 0.9,
        latencyMs: delayMs,
        warnings: options.warning ? [options.warning] : [],
      };
    },
  };
}

async function testRunsConcurrentlyAndPreservesOrder(): Promise<void> {
  console.log("\nTest: Parallel execution overlaps latency and preserves output order");

  const orchestrator = new OrchestratorService(
    {
      user_crm: makeDelayedAgent("user_crm", 70, { warning: "crm note" }),
      product: makeDelayedAgent("product", 40),
      customer_support: makeDelayedAgent("customer_support", 10, {
        warning: "kb note",
      }),
    },
    { executionMode: "parallel" },
  );

  const result = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Check order and policy",
    targetAgents: ["user_crm", "product", "customer_support"],
  });

  assert(result.executionMode === "parallel", "Expected parallel executionMode.");
  assert(result.status === "completed", `Expected completed, got ${result.status}.`);
  assert(
    result.totalLatencyMs < 115,
    `Expected parallel run < 115ms (sequential would be ~120ms+), got ${result.totalLatencyMs}ms.`,
  );
  assert(
    result.stepResults[0]?.agentType === "user_crm" &&
      result.stepResults[1]?.agentType === "product" &&
      result.stepResults[2]?.agentType === "customer_support",
    "Expected stepResults ordered to match selectedAgents despite differing finish times.",
  );
  assert(
    result.warnings[0] === "[user_crm] crm note" &&
      result.warnings[1] === "[customer_support] kb note",
    "Expected warnings aggregated in deterministic selectedAgents order.",
  );

  console.log("PASS: Parallel execution overlaps latency and preserves output order");
}

async function testMaxConcurrencyIsEnforced(): Promise<void> {
  console.log("\nTest: maxConcurrency bounds simultaneous active tasks");

  let active = 0;
  let peakActive = 0;

  const outputs = await executeInParallel(
    [1, 2, 3, 4, 5],
    async (value) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await delay(25);
      active -= 1;
      return value * 10;
    },
    { maxConcurrency: 2 },
  );

  assert(peakActive <= 2, `Expected peakActive <= 2, got ${peakActive}.`);
  assert(peakActive === 2, `Expected concurrency to reach 2, got ${peakActive}.`);
  assert(
    outputs.join(",") === "10,20,30,40,50",
    `Expected ordered results 10,20,30,40,50, got ${outputs.join(",")}.`,
  );

  console.log("PASS: maxConcurrency bounds simultaneous active tasks");
}

async function testPartialFailureIsolationInParallel(): Promise<void> {
  console.log("\nTest: Error in one parallel agent does not abort others");

  const orchestrator = new OrchestratorService(
    {
      product: makeDelayedAgent("product", 20),
      inventory: makeDelayedAgent("inventory", 30, {
        throwError: "Inventory timeout",
      }),
      customer_support: makeDelayedAgent("customer_support", 10),
    },
    { executionMode: "parallel" },
  );

  const result = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Price, stock, and return policy",
    targetAgents: ["product", "inventory", "customer_support"],
  });

  assert(result.status === "partial", `Expected partial, got ${result.status}.`);
  assert(result.stepResults[0]?.status === "completed", "Expected product completed.");
  assert(result.stepResults[1]?.status === "failed", "Expected inventory failed.");
  assert(result.stepResults[2]?.status === "completed", "Expected customer_support completed.");
  assert(
    result.errors.length === 1 &&
      result.errors[0] === "[inventory] Inventory timeout",
    "Expected inventory error captured cleanly.",
  );

  console.log("PASS: Error in one parallel agent does not abort others");
}

async function testPerRequestOverrideAndValidation(): Promise<void> {
  console.log("\nTest: Per-request executionMode override and validation");

  const orchestrator = new OrchestratorService(
    {
      product: makeDelayedAgent("product", 5),
      inventory: makeDelayedAgent("inventory", 5),
    },
    { executionMode: "parallel" },
  );

  const seq = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Check stock",
    targetAgents: ["product", "inventory"],
    executionMode: "sequential",
  });
  assert(seq.executionMode === "sequential", "Expected sequential override.");

  let threwInvalidInput = false;
  try {
    await orchestrator.run({
      tenantId: "tenant-1",
      query: "Check stock",
      maxConcurrency: 0,
    });
  } catch {
    threwInvalidInput = true;
  }
  assert(threwInvalidInput, "Expected error for invalid input maxConcurrency.");

  let threwInvalidCtor = false;
  try {
    new OrchestratorService({}, { maxConcurrency: -2 });
  } catch {
    threwInvalidCtor = true;
  }
  assert(threwInvalidCtor, "Expected error for invalid constructor maxConcurrency.");

  console.log("PASS: Per-request executionMode override and validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 7.3 Parallel Execution Unit Tests ===");
  await testRunsConcurrentlyAndPreservesOrder();
  await testMaxConcurrencyIsEnforced();
  await testPartialFailureIsolationInParallel();
  await testPerRequestOverrideAndValidation();
  console.log("\nALL PHASE 7.3 PARALLEL EXECUTION TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
