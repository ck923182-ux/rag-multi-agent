import type { Agent, AgentResponse } from "../agents/index.js";

import {
  DEFAULT_SEARCH_FALLBACK_PROFILES,
  executeAgentWithFallback,
  executeApiWithFallback,
  executeModelWithFallback,
  executeSearchWithFallback,
} from "./fallback-chain.js";
import { TimeoutError } from "./reliability.types.js";
import { calculateBackoffDelay, withRetry } from "./retry.js";
import { withTimeout } from "./timeout.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeAgent(
  type: Agent["type"],
  status: AgentResponse["status"],
  options: { throwError?: string; summary?: string } = {},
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
        data: status === "completed" ? { ok: true } : null,
        summary: options.summary ?? `${type}:${status}`,
        confidence: status === "completed" ? 0.9 : 0,
        latencyMs: 1,
        warnings: [],
      };
    },
  };
}

async function testRetry(): Promise<void> {
  console.log("\nTest 9.1: Retry with exponential backoff & non-retryable abort");

  const delays: number[] = [];
  let calls = 0;

  const result = await withRetry(
    async () => {
      calls += 1;
      if (calls < 3) {
        throw new Error("HTTP 503 service unavailable");
      }
      return "recovered";
    },
    {
      maxAttempts: 4,
      baseDelayMs: 50,
      backoffMultiplier: 2,
      maxDelayMs: 150,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert(result.value === "recovered", "Expected recovered value.");
  assert(result.attempts === 3, `Expected 3 attempts, got ${result.attempts}.`);
  assert(
    delays.join(",") === "50,100",
    `Expected delays 50,100, got ${delays.join(",")}.`,
  );

  // Jitter bounded within [0, maxDelayMs].
  const jittered = calculateBackoffDelay(2, {
    baseDelayMs: 100,
    maxDelayMs: 250,
    backoffMultiplier: 2,
    jitterRatio: 0.5,
    randomFn: () => 1,
  });
  assert(jittered <= 250 && jittered >= 200, `Unexpected jittered delay: ${jittered}.`);

  // Non-transient error stops immediately.
  let nonRetryCalls = 0;
  let threw = false;
  try {
    await withRetry(
      async () => {
        nonRetryCalls += 1;
        throw new Error("Invalid input schema");
      },
      { maxAttempts: 4, sleepFn: async () => {} },
    );
  } catch {
    threw = true;
  }
  assert(threw && nonRetryCalls === 1, "Expected immediate failure for non-transient error.");

  console.log("PASS 9.1: Retry with exponential backoff & non-retryable abort");
}

async function testTimeout(): Promise<void> {
  console.log("\nTest 9.2: Timeout fires TimeoutError and passes AbortSignal");

  const fast = await withTimeout(async () => "ok", {
    timeoutMs: 200,
    operationName: "fast-op",
  });
  assert(fast === "ok", "Expected fast operation to succeed.");

  const state = { aborted: false };
  let caughtError: unknown;
  try {
    await withTimeout(
      async (signal) =>
        new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error("should not reach")), 500);
          signal.addEventListener("abort", () => {
            state.aborted = true;
            clearTimeout(timer);
            reject(signal.reason);
          });
        }),
      { timeoutMs: 25, operationName: "slow-op" },
    );
  } catch (error) {
    caughtError = error;
  }

  assert(caughtError instanceof TimeoutError, "Expected TimeoutError instance.");
  assert(state.aborted, "Expected AbortSignal aborted when timed out.");
  assert(
    caughtError.operationName === "slow-op" && caughtError.timeoutMs === 25,
    "Expected TimeoutError metadata preserved.",
  );

  console.log("PASS 9.2: Timeout fires TimeoutError and passes AbortSignal");
}

async function testAgentFallback(): Promise<void> {
  console.log("\nTest 9.3: Agent fallback recovers from error and needs_fallback");

  const result = await executeAgentWithFallback(
    [
      makeAgent("product", "failed", { throwError: "Product DB down" }),
      makeAgent("customer_support", "needs_fallback"),
      makeAgent("user_crm", "completed", { summary: "CRM answered" }),
    ],
    { tenantId: "tenant-1", query: "Help" },
  );

  assert(result.usedFallback === true, "Expected usedFallback=true.");
  assert(result.selectedName === "user_crm", `Expected user_crm, got ${result.selectedName}.`);
  assert(result.attempts.length === 3, "Expected 3 attempts recorded.");
  assert(result.value.summary === "CRM answered", "Expected fallback agent response.");

  console.log("PASS 9.3: Agent fallback recovers from error and needs_fallback");
}

async function testApiFallback(): Promise<void> {
  console.log("\nTest 9.4: API fallback moves from failed primary to backup endpoint");

  const result = await executeApiWithFallback(
    [
      { name: "primary-crm", value: "https://primary.example.com" },
      { name: "backup-crm", value: "https://backup.example.com" },
    ],
    async (endpoint) => {
      if (endpoint.includes("primary")) {
        throw new Error("502 Bad Gateway");
      }
      return { source: endpoint, customer: "Priya" };
    },
    { retry: { maxAttempts: 2, baseDelayMs: 1, sleepFn: async () => {} } },
  );

  assert(result.usedFallback === true, "Expected usedFallback=true.");
  assert(result.selectedName === "backup-crm", "Expected backup-crm selected.");
  assert(result.value.customer === "Priya", "Expected backup payload.");

  console.log("PASS 9.4: API fallback moves from failed primary to backup endpoint");
}

async function testModelFallback(): Promise<void> {
  console.log("\nTest 9.5: Model fallback switches provider/model cleanly");

  const result = await executeModelWithFallback(
    [
      { provider: "anthropic", model: "claude-sonnet" },
      { provider: "openai", model: "gpt-4o-mini" },
      { provider: "google", model: "gemini-flash" },
    ],
    async (candidate) => {
      if (candidate.provider === "anthropic") {
        throw new Error("429 rate limit exceeded");
      }
      return `answered-by:${candidate.provider}/${candidate.model}`;
    },
  );

  assert(result.usedFallback === true, "Expected usedFallback=true.");
  assert(result.selectedName === "openai/gpt-4o-mini", "Expected openai/gpt-4o-mini.");
  assert(
    result.value === "answered-by:openai/gpt-4o-mini",
    "Expected model output.",
  );

  console.log("PASS 9.5: Model fallback switches provider/model cleanly");
}

async function testSearchFallback(): Promise<void> {
  console.log("\nTest 9.6: Search fallback walks profiles on error and empty results");

  const result = await executeSearchWithFallback(
    DEFAULT_SEARCH_FALLBACK_PROFILES,
    async (profile) => {
      if (profile === "production_default") {
        throw new Error("Embedding service offline");
      }
      if (profile === "hybrid_rrf") {
        return { totalResults: 0, results: [] };
      }
      return { totalResults: 2, results: ["doc-1", "doc-2"] };
    },
  );

  assert(result.usedFallback === true, "Expected usedFallback=true.");
  assert(result.selectedName === "keyword", `Expected keyword, got ${result.selectedName}.`);
  assert(result.attempts.length === 3, "Expected 3 profile attempts.");
  assert(result.value.totalResults === 2, "Expected 2 search results.");

  console.log("PASS 9.6: Search fallback walks profiles on error and empty results");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 9 Reliability Unit Tests (9.1–9.6) ===");
  await testRetry();
  await testTimeout();
  await testAgentFallback();
  await testApiFallback();
  await testModelFallback();
  await testSearchFallback();
  console.log("\nALL PHASE 9 RELIABILITY TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
