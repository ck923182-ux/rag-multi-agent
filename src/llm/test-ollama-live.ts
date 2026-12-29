import "dotenv/config";

import { loadLlmEnvConfig } from "./llm.config.js";
import { OllamaProvider } from "./providers/ollama.provider.js";

/**
 * Live smoke test for local Ollama (default model: qwen3:4b).
 * Run after installing Ollama and pulling the model:
 *   irm https://ollama.com/install.ps1 | iex
 *   ollama pull qwen3:4b
 *   npx tsx src/llm/test-ollama-live.ts
 */
async function runLiveOllamaTest(): Promise<void> {
  const config = loadLlmEnvConfig();
  const provider = new OllamaProvider({
    baseUrl: config.ollamaBaseUrl,
    defaultModel: config.ollamaModel,
  });

  console.log(`Checking Ollama at ${config.ollamaBaseUrl} (model: ${config.ollamaModel})...`);

  const models = await provider.listModels();
  console.log("Installed Ollama models:", models.join(", ") || "(none)");

  if (!models.some((name) => name === config.ollamaModel || name.startsWith(`${config.ollamaModel}`))) {
    throw new Error(
      `Model "${config.ollamaModel}" is not installed. Run: ollama pull ${config.ollamaModel}`,
    );
  }

  const response = await provider.generate({
    messages: [
      { role: "system", content: "You are a concise customer support assistant." },
      { role: "user", content: "Reply with one short sentence confirming the RAG LLM Gateway is working." },
    ],
    temperature: 0.2,
    maxTokens: 80,
  });

  console.log("\n--- Ollama Response ---");
  console.log(`Provider: ${response.provider}`);
  console.log(`Model:    ${response.model}`);
  console.log(`Latency:  ${response.latencyMs}ms`);
  console.log(`Tokens:   in=${response.usage.inputTokens}, out=${response.usage.outputTokens}, total=${response.usage.totalTokens}`);
  console.log(`Cost:     $${response.estimatedCost ?? 0}`);
  console.log(`Answer:   ${response.text}`);
  console.log("\nPASS: Live Ollama test succeeded.");
}

runLiveOllamaTest().catch((error) => {
  console.error("FAIL: Live Ollama test failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
