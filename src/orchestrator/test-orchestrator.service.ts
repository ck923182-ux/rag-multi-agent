import type {
  Agent,
  AgentResponse,
  AgentStatus,
  AgentType,
} from "../agents/index.js";

import {
  OrchestratorService,
  createDefaultOrchestrator,
} from "./orchestrator.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeMockAgent(
  type: AgentType,
  status: AgentStatus = "completed",
  options: { error?: string; throwError?: string; warning?: string } = {},
): Agent {
  return {
    type,
    async execute(request): Promise<AgentResponse> {
      if (options.throwError) {
        throw new Error(options.throwError);
      }

      return {
        agentType: type,
        status,
        tenantId: request.tenantId,
        query: request.query,
        data: status === "failed" ? null : { ok: true },
        summary: `${type} finished with ${status}`,
        confidence: status === "completed" ? 0.9 : 0,
        latencyMs: 1.5,
        warnings: options.warning ? [options.warning] : [],
        ...(options.error !== undefined ? { error: options.error } : {}),
      };
    },
  };
}

async function testDefaultOrchestratorRegistersAllPhase6Agents(): Promise<void> {
  console.log("\nTest: Default orchestrator registers all 5 Phase 6 agents");

  const orchestrator = createDefaultOrchestrator();
  const registered = orchestrator.listAgents();

  for (const expected of [
    "customer_support",
    "user_crm",
    "product",
    "inventory",
    "kb_tracking",
  ] as AgentType[]) {
    assert(registered.includes(expected), `Expected ${expected} registered.`);
  }

  console.log("PASS: Default orchestrator registers all 5 Phase 6 agents");
}

async function testDefaultAndExplicitTargetExecution(): Promise<void> {
  console.log("\nTest: Default agent and explicit targetAgents deduplication");

  const orchestrator = new OrchestratorService({
    customer_support: makeMockAgent("customer_support", "completed", {
      warning: "minor warning",
    }),
    product: makeMockAgent("product", "completed"),
  });

  const defaultRun = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Return policy?",
    requestId: "req-fixed",
  });
  assert(defaultRun.requestId === "req-fixed", "Expected requestId preserved.");
  assert(defaultRun.status === "completed", "Expected completed status.");
  assert(
    defaultRun.selectedAgents.length === 1 &&
      defaultRun.selectedAgents[0] === "customer_support",
    "Expected customer_support default.",
  );
  assert(
    defaultRun.warnings.some((w) => w.includes("[customer_support] minor warning")),
    "Expected agent warning prefixed cleanly.",
  );

  const multiRun = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Laptop details",
    targetAgents: ["product", "customer_support", "product"],
  });
  assert(
    multiRun.selectedAgents.length === 2,
    "Expected duplicate targetAgents to be deduplicated.",
  );
  assert(
    multiRun.stepResults[0]?.agentType === "product" &&
      multiRun.stepResults[1]?.agentType === "customer_support",
    "Expected sequential order preserved.",
  );

  console.log("PASS: Default agent and explicit targetAgents deduplication");
}

async function testPartialFailedAndSkippedStatuses(): Promise<void> {
  console.log("\nTest: Handles skipped, partial, failed, and no_agents statuses");

  const orchestrator = new OrchestratorService({
    product: makeMockAgent("product", "completed"),
    inventory: makeMockAgent("inventory", "failed", { error: "DB down" }),
    user_crm: makeMockAgent("user_crm", "completed", {
      throwError: "Unexpected boom",
    }),
  });

  const partial = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Check stock",
    targetAgents: ["product", "inventory", "kb_tracking"],
  });
  assert(partial.status === "partial", `Expected partial, got ${partial.status}.`);
  assert(
    partial.stepResults[2]?.status === "skipped",
    "Expected unregistered kb_tracking to be skipped.",
  );
  assert(partial.errors.length === 1, "Expected 1 error recorded.");

  const allFailed = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Check order",
    targetAgents: ["inventory", "user_crm"],
  });
  assert(allFailed.status === "failed", `Expected failed, got ${allFailed.status}.`);
  assert(allFailed.errors.length === 2, "Expected both errors captured.");

  const noAgents = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Anything",
    targetAgents: [],
  });
  assert(noAgents.status === "no_agents", `Expected no_agents, got ${noAgents.status}.`);

  console.log("PASS: Handles skipped, partial, failed, and no_agents statuses");
}

async function testValidation(): Promise<void> {
  console.log("\nTest: Input validation");

  const orchestrator = new OrchestratorService();
  const cases: Array<() => Promise<unknown>> = [
    () => orchestrator.run({ tenantId: "   ", query: "hello" }),
    () => orchestrator.run({ tenantId: "t1", query: "   " }),
    () => orchestrator.run({ tenantId: "t1", query: "hello", topK: 0 }),
    () => orchestrator.run({ tenantId: "t1", query: "hello", topK: 101 }),
  ];

  for (const run of cases) {
    let threw = false;
    try {
      await run();
    } catch {
      threw = true;
    }
    assert(threw, "Expected validation error.");
  }

  console.log("PASS: Input validation");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 7.1 Orchestrator Core Unit Tests ===");
  await testDefaultOrchestratorRegistersAllPhase6Agents();
  await testDefaultAndExplicitTargetExecution();
  await testPartialFailedAndSkippedStatuses();
  await testValidation();
  console.log("\nALL PHASE 7.1 ORCHESTRATOR CORE TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
