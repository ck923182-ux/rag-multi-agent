import type { Agent, AgentResponse, AgentType } from "../agents/index.js";

import { AgentRouterService } from "./agent-router.service.js";
import { OrchestratorService } from "./orchestrator.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeMockAgent(type: AgentType): Agent {
  return {
    type,
    async execute(request): Promise<AgentResponse> {
      return {
        agentType: type,
        status: "completed",
        tenantId: request.tenantId,
        query: request.query,
        data: { ok: true },
        summary: `${type} completed`,
        confidence: 0.9,
        latencyMs: 1,
        warnings: [],
      };
    },
  };
}

async function testOrderAndReturnRoutesMultiAgent(): Promise<void> {
  console.log("\nTest: Order + return query routes to user_crm, customer_support, kb_tracking");

  const router = new AgentRouterService();
  const result = await router.route(
    "Where is my order ORD-1001 and can I return it?",
  );

  assert(result.selectedAgents.includes("user_crm"), "Expected user_crm.");
  assert(
    result.selectedAgents.includes("customer_support"),
    "Expected customer_support.",
  );
  assert(
    result.selectedAgents.includes("kb_tracking"),
    "Expected kb_tracking attached with customer_support.",
  );
  assert(result.wasDefaulted === false, "Expected wasDefaulted=false.");

  console.log("PASS: Order + return query routes to user_crm, customer_support, kb_tracking");
}

async function testStockAndProductRouting(): Promise<void> {
  console.log("\nTest: Stock-only vs price+stock vs SKU-only routing");

  const router = new AgentRouterService();

  const stockOnly = await router.route("Is SKU-LP-100 in stock?");
  assert(
    stockOnly.selectedAgents.length === 1 &&
      stockOnly.selectedAgents[0] === "inventory",
    `Expected [inventory], got [${stockOnly.selectedAgents.join(", ")}].`,
  );

  const priceAndStock = await router.route(
    "What is the price and stock availability of ProBook Laptop?",
  );
  assert(
    priceAndStock.selectedAgents.includes("inventory") &&
      priceAndStock.selectedAgents.includes("product"),
    "Expected both inventory and product when price + stock asked.",
  );

  const skuOnly = await router.route("Show details for SKU-LP-100");
  assert(
    skuOnly.selectedAgents.includes("product") &&
      !skuOnly.selectedAgents.includes("inventory"),
    "Expected product without inventory for details query.",
  );

  console.log("PASS: Stock-only vs price+stock vs SKU-only routing");
}

async function testContextAndDefaultRouting(): Promise<void> {
  console.log("\nTest: Context-driven routing and default fallback");

  const router = new AgentRouterService();

  const ctxCustomer = await router.route("Show recent history", {
    customerId: "11111111-1111-4111-8111-111111111111",
  });
  assert(
    ctxCustomer.selectedAgents.includes("user_crm"),
    "Expected user_crm from context.customerId.",
  );

  const fallback = await router.route("Hello there");
  assert(fallback.wasDefaulted === true, "Expected wasDefaulted=true.");
  assert(
    fallback.selectedAgents.includes("customer_support") &&
      fallback.selectedAgents.includes("kb_tracking"),
    "Expected customer_support + kb_tracking default.",
  );

  console.log("PASS: Context-driven routing and default fallback");
}

async function testOptionsAndValidation(): Promise<void> {
  console.log("\nTest: includeKbTracking, availableAgents, maxAgents, validation");

  const router = new AgentRouterService();

  const noTracking = await router.route("What is the refund policy?", undefined, {
    includeKbTracking: false,
  });
  assert(
    noTracking.selectedAgents.includes("customer_support") &&
      !noTracking.selectedAgents.includes("kb_tracking"),
    "Expected kb_tracking excluded when includeKbTracking=false.",
  );

  const filtered = await router.route(
    "Where is order ORD-1001 and can I return it?",
    undefined,
    { availableAgents: ["user_crm"] },
  );
  assert(
    filtered.selectedAgents.length === 1 &&
      filtered.selectedAgents[0] === "user_crm",
    "Expected only availableAgents returned.",
  );

  const capped = await router.route(
    "Where is order ORD-1001 and can I return it?",
    undefined,
    { maxAgents: 2 },
  );
  assert(capped.selectedAgents.length === 2, "Expected maxAgents=2 cap.");

  let threwBlank = false;
  try {
    await router.route("   ");
  } catch {
    threwBlank = true;
  }
  assert(threwBlank, "Expected error for blank query.");

  let threwMax = false;
  try {
    await router.route("hello", undefined, { maxAgents: 0 });
  } catch {
    threwMax = true;
  }
  assert(threwMax, "Expected error for maxAgents=0.");

  console.log("PASS: includeKbTracking, availableAgents, maxAgents, validation");
}

async function testOrchestratorIntegrationWithRouting(): Promise<void> {
  console.log("\nTest: Orchestrator auto-routes when enableRouting=true");

  const orchestrator = new OrchestratorService(
    {
      customer_support: makeMockAgent("customer_support"),
      user_crm: makeMockAgent("user_crm"),
      product: makeMockAgent("product"),
      inventory: makeMockAgent("inventory"),
      kb_tracking: makeMockAgent("kb_tracking"),
    },
    { enableRouting: true },
  );

  const autoResult = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Track order ORD-1001 and refund policy",
  });
  assert(autoResult.routing !== undefined, "Expected routing metadata attached.");
  assert(
    autoResult.selectedAgents.includes("user_crm") &&
      autoResult.selectedAgents.includes("customer_support") &&
      autoResult.selectedAgents.includes("kb_tracking"),
    "Expected auto-routed multi-agent execution.",
  );

  const overrideResult = await orchestrator.run({
    tenantId: "tenant-1",
    query: "Track order ORD-1001 and refund policy",
    targetAgents: ["product"],
  });
  assert(overrideResult.routing === undefined, "Expected routing bypassed on override.");
  assert(
    overrideResult.selectedAgents.length === 1 &&
      overrideResult.selectedAgents[0] === "product",
    "Expected explicit targetAgents override.",
  );

  console.log("PASS: Orchestrator auto-routes when enableRouting=true");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 7.2 Multi-Agent Routing Unit Tests ===");
  await testOrderAndReturnRoutesMultiAgent();
  await testStockAndProductRouting();
  await testContextAndDefaultRouting();
  await testOptionsAndValidation();
  await testOrchestratorIntegrationWithRouting();
  console.log("\nALL PHASE 7.2 MULTI-AGENT ROUTING TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
