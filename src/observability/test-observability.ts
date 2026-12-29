import { MetricsService, computeLatencySummary } from "./metrics.service.js";
import { TracerService } from "./tracer.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function testRequestTracing(): Promise<void> {
  console.log("\nTest 11.1: TracerService records parent/child spans and tenant filtering");

  const tracer = new TracerService();
  const traceId = tracer.createTraceId();

  const root = await tracer.withSpan(
    { traceId, name: "orchestrator.run", tenantId: "tenant-1" },
    async (parent) => {
      parent.setAttribute("query", "ORD-1001");
      await tracer.withSpan(
        {
          traceId,
          parentSpanId: parent.spanId,
          name: "agent.user_crm",
          tenantId: "tenant-1",
        },
        async () => "ok",
      );
      return "done";
    },
  );
  assert(root === "done", "Expected return value propagated.");

  let caught = false;
  try {
    await tracer.withSpan(
      { traceId, name: "llm.generate", tenantId: "tenant-1" },
      async () => {
        throw new Error("Timeout");
      },
    );
  } catch {
    caught = true;
  }
  assert(caught, "Expected error rethrown.");

  const t1Spans = tracer.getTrace(traceId, "tenant-1");
  assert(t1Spans.length === 3, `Expected 3 spans, got ${t1Spans.length}.`);
  assert(
    t1Spans.some((s) => s.status === "error" && s.errorMessage === "Timeout"),
    "Expected error span recorded.",
  );
  assert(
    tracer.getTrace(traceId, "tenant-2").length === 0,
    "Expected tenant isolation on trace reads.",
  );

  console.log("PASS 11.1: TracerService records parent/child spans and tenant filtering");
}

async function testMetricsTokensCostLatencyErrors(): Promise<void> {
  console.log("\nTest 11.2–11.7: Collects agent, search, LLM tokens/cost, latency, tools, errors");

  const metrics = new MetricsService();

  // 11.2 Agent metrics
  metrics.recordAgentRun({
    tenantId: "tenant-1",
    agentType: "customer_support",
    status: "completed",
    latencyMs: 40,
  });
  metrics.recordAgentRun({
    tenantId: "tenant-1",
    agentType: "user_crm",
    status: "failed",
    latencyMs: 120,
    errorMessage: "DB connection lost",
  });
  metrics.recordAgentRun({
    tenantId: "tenant-2",
    agentType: "product",
    status: "completed",
    latencyMs: 15,
  });

  // 11.3 Search metrics
  metrics.recordSearch({
    tenantId: "tenant-1",
    profile: "production_default",
    latencyMs: 35,
    resultCount: 0,
    confidence: 0,
    usedFallback: true,
    isLowConfidence: true,
  });
  metrics.recordSearch({
    tenantId: "tenant-1",
    profile: "keyword",
    latencyMs: 15,
    resultCount: 3,
    confidence: 0.8,
    usedFallback: false,
    isLowConfidence: false,
  });

  // 11.4 + 11.5 LLM tokens & cost via Phase 10 logger adapter
  const llmLogger = metrics.createLlmCallLogger();
  await llmLogger.log({
    tenantId: "tenant-1",
    provider: "ollama",
    model: "qwen3:4b",
    status: "succeeded",
    inputTokens: 100,
    outputTokens: 50,
    estimatedCost: 0,
    currency: "USD",
    latencyMs: 4100,
    metadata: {},
    startedAt: "2026-12-29T09:00:00Z",
    completedAt: "2026-12-29T09:00:04Z",
  });
  await llmLogger.log({
    tenantId: "tenant-1",
    provider: "claude",
    model: "claude-3-5-sonnet-latest",
    status: "succeeded",
    inputTokens: 1000,
    outputTokens: 500,
    cachedInputTokens: 200,
    estimatedCost: 0.0105,
    currency: "USD",
    latencyMs: 900,
    metadata: {},
    startedAt: "2026-12-29T09:00:05Z",
    completedAt: "2026-12-29T09:00:06Z",
  });
  await llmLogger.log({
    tenantId: "tenant-1",
    provider: "openai",
    model: "gpt-4o-mini",
    status: "failed",
    latencyMs: 300,
    errorCode: "RATE_LIMIT",
    errorMessage: "429 Too Many Requests",
    metadata: {},
    startedAt: "2026-12-29T09:00:07Z",
    completedAt: "2026-12-29T09:00:07Z",
  });

  // Phase 8 ToolExecutionLogger adapter
  const toolLogger = metrics.createToolExecutionLogger();
  await toolLogger.log({
    tenantId: "tenant-1",
    toolName: "wordpress.search_posts",
    toolVersion: 1,
    status: "succeeded",
    arguments: {},
    resultMetadata: {},
    latencyMs: 85,
    startedAt: "2026-12-29T09:00:08Z",
    completedAt: "2026-12-29T09:00:08Z",
  });

  // 11.6 Latency percentiles
  const latency = computeLatencySummary([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert(latency.minMs === 10 && latency.maxMs === 100, "Expected min=10, max=100.");
  assert(latency.avgMs === 55, "Expected avg=55.");
  assert(latency.p50Ms === 50 && latency.p95Ms === 100, `Unexpected percentiles: p50=${latency.p50Ms}, p95=${latency.p95Ms}.`);

  const t1 = metrics.getSnapshot("tenant-1");
  assert(t1.agents.totalRuns === 2 && t1.agents.failed === 1, "Expected 2 tenant-1 agent runs.");
  assert(t1.search.totalSearches === 2 && t1.search.fallbackCount === 1 && t1.search.emptyResultCount === 1, "Expected search stats.");
  assert(t1.search.avgConfidence === 0.4, `Expected avgConfidence=0.4, got ${t1.search.avgConfidence}.`);
  assert(t1.llm.totalTokens === 1650, `Expected 1650 totalTokens, got ${t1.llm.totalTokens}.`);
  assert(t1.llm.totalCachedInputTokens === 200, "Expected 200 cached input tokens.");
  assert(t1.llm.totalEstimatedCostUsd === 0.0105, `Expected cost 0.0105, got ${t1.llm.totalEstimatedCostUsd}.`);
  assert(t1.tools.totalCalls === 1 && t1.tools.succeeded === 1, "Expected 1 tool run.");
  assert(t1.errors.totalErrors === 2, `Expected 2 tracked errors, got ${t1.errors.totalErrors}.`);
  assert(t1.errors.bySource.agent === 1 && t1.errors.bySource.llm === 1, "Expected errors grouped by source.");

  const t2 = metrics.getSnapshot("tenant-2");
  assert(t2.agents.totalRuns === 1 && t2.llm.totalCalls === 0 && t2.errors.totalErrors === 0, "Expected tenant-isolated snapshot.");

  console.log("PASS 11.2–11.7: Collects agent, search, LLM tokens/cost, latency, tools, errors");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 11 Observability Unit Tests (11.1–11.7) ===");
  await testRequestTracing();
  await testMetricsTokensCostLatencyErrors();
  console.log("\nALL PHASE 11 OBSERVABILITY TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
