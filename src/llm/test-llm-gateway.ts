import {
  estimateLlmCostUsd,
  loadLlmEnvConfig,
  parseFallbackTargets,
} from "./llm.config.js";
import { LlmGatewayService, createLlmGatewayFromEnv } from "./llm-gateway.service.js";
import type { LlmCallLogRecord } from "./llm.types.js";
import { ClaudeProvider } from "./providers/claude.provider.js";
import { GeminiProvider } from "./providers/gemini.provider.js";
import { OllamaProvider } from "./providers/ollama.provider.js";
import { OpenAiProvider } from "./providers/openai.provider.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeJsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

async function testClaudeProvider(): Promise<void> {
  console.log("\nTest 10.2: ClaudeProvider formats system/messages and parses usage");

  let capturedHeader = "";
  let capturedBody: Record<string, unknown> = {};

  const provider = new ClaudeProvider({
    apiKey: "sk-ant-test",
    fetchFn: async (_input, init) => {
      const headers = new Headers(init?.headers);
      capturedHeader = headers.get("x-api-key") ?? "";
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return makeJsonResponse({
        id: "msg_123",
        model: "claude-3-5-sonnet-latest",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Hello from Claude." }],
        usage: {
          input_tokens: 20,
          output_tokens: 10,
          cache_read_input_tokens: 5,
        },
      });
    },
  });

  const res = await provider.generate({
    messages: [
      { role: "system", content: "You are concise." },
      { role: "user", content: "Hi" },
    ],
  });

  assert(capturedHeader === "sk-ant-test", "Expected x-api-key header.");
  assert(capturedBody["system"] === "You are concise.", "Expected system extracted.");
  assert(res.text === "Hello from Claude.", "Expected parsed text.");
  assert(res.usage.totalTokens === 30, "Expected totalTokens=30.");
  assert(res.usage.cachedInputTokens === 5, "Expected cachedInputTokens=5.");

  console.log("PASS 10.2: ClaudeProvider formats system/messages and parses usage");
}

async function testOpenAiAndCompatibleProvider(): Promise<void> {
  console.log("\nTest 10.3: OpenAiProvider supports OpenAI and free/custom OpenAI-compatible endpoints");

  let capturedUrl = "";
  const custom = new OpenAiProvider({
    providerName: "openai_compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKey: "gsk-free-key",
    defaultModel: "llama-3.3-70b-versatile",
    fetchFn: async (input) => {
      capturedUrl = String(input);
      return makeJsonResponse({
        id: "chatcmpl_1",
        model: "llama-3.3-70b-versatile",
        choices: [
          {
            finish_reason: "stop",
            message: { content: "Hello from Groq!" },
          },
        ],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 6,
          total_tokens: 18,
        },
      });
    },
  });

  const res = await custom.generate({
    messages: [{ role: "user", content: "Hi" }],
  });

  assert(
    capturedUrl === "https://api.groq.com/openai/v1/chat/completions",
    `Unexpected URL: ${capturedUrl}`,
  );
  assert(res.provider === "openai_compatible", "Expected openai_compatible provider.");
  assert(res.text === "Hello from Groq!", "Expected parsed response.");
  assert(res.usage.totalTokens === 18, "Expected totalTokens=18.");

  // Official OpenAI provider requires API key.
  let threwMissingKey = false;
  try {
    new OpenAiProvider({ apiKey: "   " });
  } catch {
    threwMissingKey = true;
  }
  assert(threwMissingKey, "Expected error when OPENAI_API_KEY missing.");

  console.log("PASS 10.3: OpenAiProvider supports OpenAI and free/custom OpenAI-compatible endpoints");
}

async function testGeminiProvider(): Promise<void> {
  console.log("\nTest 10.4: GeminiProvider maps roles, sends x-goog-api-key, parses response");

  let capturedUrl = "";
  let capturedKey = "";

  const provider = new GeminiProvider({
    apiKey: "gem-test-key",
    fetchFn: async (input, init) => {
      capturedUrl = String(input);
      capturedKey = new Headers(init?.headers).get("x-goog-api-key") ?? "";
      return makeJsonResponse({
        modelVersion: "gemini-2.0-flash",
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: "Hello from Gemini." }] },
          },
        ],
        usageMetadata: {
          promptTokenCount: 15,
          candidatesTokenCount: 5,
          totalTokenCount: 20,
        },
      });
    },
  });

  const res = await provider.generate({
    messages: [
      { role: "system", content: "Be helpful." },
      { role: "user", content: "Hello" },
    ],
  });

  assert(capturedKey === "gem-test-key", "Expected x-goog-api-key header.");
  assert(!capturedUrl.includes("gem-test-key"), "API key must not appear in URL.");
  assert(res.text === "Hello from Gemini.", "Expected parsed Gemini text.");
  assert(res.usage.totalTokens === 20, "Expected totalTokens=20.");

  console.log("PASS 10.4: GeminiProvider maps roles, sends x-goog-api-key, parses response");
}

async function testOllamaProvider(): Promise<void> {
  console.log("\nTest: OllamaProvider defaults to qwen3:4b, strips <think> tags, cost=0");

  let capturedBody: Record<string, unknown> = {};

  const provider = new OllamaProvider({
    fetchFn: async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return makeJsonResponse({ models: [{ name: "qwen3:4b" }] });
      }
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return makeJsonResponse({
        model: "qwen3:4b",
        done_reason: "stop",
        message: {
          role: "assistant",
          content: "<think>internal reasoning</think>\nReturns are accepted within 7 days.",
        },
        prompt_eval_count: 25,
        eval_count: 10,
      });
    },
  });

  const models = await provider.listModels();
  assert(models.includes("qwen3:4b"), "Expected qwen3:4b listed.");

  const res = await provider.generate({
    messages: [{ role: "user", content: "Return policy?" }],
  });

  assert(capturedBody["stream"] === false, "Expected stream=false.");
  assert(capturedBody["think"] === false, "Expected think=false.");
  assert(
    res.text === "Returns are accepted within 7 days.",
    `Expected thinking tag stripped, got "${res.text}".`,
  );
  assert(res.estimatedCost === 0, "Expected local Ollama cost=0.");
  assert(res.usage.totalTokens === 35, "Expected totalTokens=35.");

  console.log("PASS: OllamaProvider defaults to qwen3:4b, strips <think> tags, cost=0");
}

async function testGatewayFallbackLoggingAndConfig(): Promise<void> {
  console.log("\nTest 10.5: Gateway fallback (claude -> ollama/qwen3:4b), cost, logging & env parsing");

  const cfg = loadLlmEnvConfig({
    LLM_PROVIDER: "ollama",
    LLM_FALLBACK_MODELS: "claude:claude-3-5-sonnet-latest,openai:gpt-4o-mini,ollama:qwen3:4b",
    ANTHROPIC_API_KEY: "sk-ant-test",
    CUSTOM_LLM_BASE_URL: "https://openrouter.ai/api/v1",
    CUSTOM_LLM_API_KEY: "or-key",
    CUSTOM_LLM_MODEL: "meta-llama/llama-3.3-70b-instruct:free",
  });
  assert(cfg.provider === "ollama", "Expected ollama default provider.");
  assert(cfg.model === "qwen3:4b", "Expected qwen3:4b default model.");
  assert(cfg.fallbackTargets.length === 3, "Expected 3 parsed fallback targets.");

  const envGateway = createLlmGatewayFromEnv(cfg);
  assert(
    envGateway.listProviders().includes("ollama") &&
      envGateway.listProviders().includes("claude") &&
      envGateway.listProviders().includes("openai_compatible"),
    "Expected ollama, claude, and openai_compatible registered from env.",
  );

  const parsed = parseFallbackTargets("gemini,ollama:qwen3:4b");
  assert(
    parsed[0]?.provider === "gemini" &&
      parsed[0]?.model === "gemini-2.0-flash" &&
      parsed[1]?.model === "qwen3:4b",
    "Expected fallback target parsing with colon inside model name (qwen3:4b).",
  );

  const sonnetCost = estimateLlmCostUsd("claude", "claude-3-5-sonnet-latest", 1_000_000, 1_000_000);
  assert(sonnetCost === 18, `Expected $18 cost for 1M in + 1M out Sonnet, got ${sonnetCost}.`);
  assert(estimateLlmCostUsd("ollama", "qwen3:4b", 5000, 2000) === 0, "Expected $0 for ollama.");

  const logs: LlmCallLogRecord[] = [];
  const gateway = new LlmGatewayService(
    [
      new ClaudeProvider({
        apiKey: "sk-ant-test",
        fetchFn: async () => makeJsonResponse({ error: "rate limited" }, 429, "Too Many Requests"),
      }),
      new OllamaProvider({
        fetchFn: async () =>
          makeJsonResponse({
            model: "qwen3:4b",
            message: { role: "assistant", content: "Served by local fallback!" },
            prompt_eval_count: 10,
            eval_count: 5,
          }),
      }),
    ],
    {
      defaultProvider: "claude",
      fallbackTargets: [{ provider: "ollama", model: "qwen3:4b" }],
      retry: { maxAttempts: 1 },
      logger: {
        async log(record) {
          logs.push(record);
        },
      },
    },
  );

  const res = await gateway.generate({
    tenantId: "tenant-1",
    messages: [{ role: "user", content: "Hello" }],
  });

  assert(res.provider === "ollama", `Expected fallback to ollama, got ${res.provider}.`);
  assert(res.text === "Served by local fallback!", "Expected fallback text.");
  assert(logs.length === 2, `Expected 2 call logs (1 failed, 1 succeeded), got ${logs.length}.`);
  assert(
    logs[0]?.status === "failed" && logs[1]?.status === "succeeded",
    "Expected failed then succeeded log entries.",
  );

  console.log("PASS 10.5: Gateway fallback (claude -> ollama/qwen3:4b), cost, logging & env parsing");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 10 LLM Gateway Unit Tests ===");
  await testClaudeProvider();
  await testOpenAiAndCompatibleProvider();
  await testGeminiProvider();
  await testOllamaProvider();
  await testGatewayFallbackLoggingAndConfig();
  console.log("\nALL PHASE 10 LLM GATEWAY TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
