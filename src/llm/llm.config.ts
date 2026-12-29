import type { LlmModelPricing, LlmProviderName } from "./llm.types.js";

export interface LlmFallbackTarget {
  provider: LlmProviderName;
  model: string;
}

export interface LlmGatewayEnvConfig {
  provider: LlmProviderName;
  model: string;
  fallbackTargets: LlmFallbackTarget[];
  timeoutMs: number;
  maxRetries: number;
  ollamaBaseUrl: string;
  ollamaModel: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  customBaseUrl?: string;
  customApiKey?: string;
  customModel?: string;
}

export const DEFAULT_MODELS_BY_PROVIDER: Record<LlmProviderName, string> = {
  ollama: "qwen3:4b",
  claude: "claude-3-5-sonnet-latest",
  openai: "gpt-4o-mini",
  gemini: "gemini-2.0-flash",
  openai_compatible: "llama-3.3-70b-versatile",
};

/**
 * Approximate pricing table (USD per 1M tokens) used for Phase 11 cost estimation.
 * Local Ollama models are always $0. Override/extend as pricing updates.
 */
export const MODEL_PRICING_USD_PER_MILLION: Record<string, LlmModelPricing> = {
  "ollama/*": { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  "claude-3-5-sonnet-latest": { inputPerMillionUsd: 3, outputPerMillionUsd: 15 },
  "claude-3-5-haiku-latest": { inputPerMillionUsd: 0.8, outputPerMillionUsd: 4 },
  "gpt-4o": { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 },
  "gpt-4o-mini": { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  "gemini-2.0-flash": { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4 },
  "gemini-1.5-pro": { inputPerMillionUsd: 1.25, outputPerMillionUsd: 5 },
};

const VALID_PROVIDERS = new Set<LlmProviderName>([
  "ollama",
  "claude",
  "openai",
  "gemini",
  "openai_compatible",
]);

function readOptionalEnv(
  source: NodeJS.ProcessEnv,
  key: string,
): string | undefined {
  const value = source[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  key: string,
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${key} must be a non-negative integer (received "${raw}").`);
  }
  return parsed;
}

/**
 * Parses `LLM_FALLBACK_MODELS` such as:
 *   "claude:claude-3-5-sonnet-latest,openai:gpt-4o-mini,ollama:qwen3:4b"
 */
export function parseFallbackTargets(
  raw: string | undefined,
): LlmFallbackTarget[] {
  if (!raw || !raw.trim()) {
    return [];
  }

  const targets: LlmFallbackTarget[] = [];

  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    const colonIndex = trimmed.indexOf(":");
    if (colonIndex === -1) {
      const provider = trimmed.toLowerCase() as LlmProviderName;
      if (!VALID_PROVIDERS.has(provider)) {
        throw new Error(`Invalid LLM fallback provider "${trimmed}".`);
      }
      targets.push({
        provider,
        model: DEFAULT_MODELS_BY_PROVIDER[provider],
      });
      continue;
    }

    const provider = trimmed.slice(0, colonIndex).trim().toLowerCase() as LlmProviderName;
    const model = trimmed.slice(colonIndex + 1).trim();

    if (!VALID_PROVIDERS.has(provider)) {
      throw new Error(`Invalid LLM fallback provider "${provider}".`);
    }
    if (!model) {
      throw new Error(`Missing model name in fallback target "${trimmed}".`);
    }

    targets.push({ provider, model });
  }

  return targets;
}

export function loadLlmEnvConfig(
  source: NodeJS.ProcessEnv = process.env,
): LlmGatewayEnvConfig {
  const rawProvider = readOptionalEnv(source, "LLM_PROVIDER")?.toLowerCase();
  const provider: LlmProviderName =
    rawProvider && VALID_PROVIDERS.has(rawProvider as LlmProviderName)
      ? (rawProvider as LlmProviderName)
      : "ollama";

  if (rawProvider && !VALID_PROVIDERS.has(rawProvider as LlmProviderName)) {
    throw new Error(
      `Invalid LLM_PROVIDER "${rawProvider}". Expected one of: ${[...VALID_PROVIDERS].join(", ")}.`,
    );
  }

  const ollamaBaseUrl =
    readOptionalEnv(source, "OLLAMA_BASE_URL") ?? "http://localhost:11434";
  const ollamaModel = readOptionalEnv(source, "OLLAMA_MODEL") ?? "qwen3:4b";

  const customModel = readOptionalEnv(source, "CUSTOM_LLM_MODEL");
  const model =
    readOptionalEnv(source, "LLM_MODEL") ??
    (provider === "ollama"
      ? ollamaModel
      : provider === "openai_compatible" && customModel
        ? customModel
        : DEFAULT_MODELS_BY_PROVIDER[provider]);

  const config: LlmGatewayEnvConfig = {
    provider,
    model,
    fallbackTargets: parseFallbackTargets(
      readOptionalEnv(source, "LLM_FALLBACK_MODELS"),
    ),
    timeoutMs: parsePositiveInt(
      readOptionalEnv(source, "LLM_TIMEOUT_MS"),
      60000,
      "LLM_TIMEOUT_MS",
    ),
    maxRetries: parsePositiveInt(
      readOptionalEnv(source, "LLM_MAX_RETRIES"),
      2,
      "LLM_MAX_RETRIES",
    ),
    ollamaBaseUrl,
    ollamaModel,
  };

  const anthropicApiKey = readOptionalEnv(source, "ANTHROPIC_API_KEY");
  if (anthropicApiKey !== undefined) config.anthropicApiKey = anthropicApiKey;

  const openaiApiKey = readOptionalEnv(source, "OPENAI_API_KEY");
  if (openaiApiKey !== undefined) config.openaiApiKey = openaiApiKey;

  const geminiApiKey = readOptionalEnv(source, "GEMINI_API_KEY");
  if (geminiApiKey !== undefined) config.geminiApiKey = geminiApiKey;

  const customBaseUrl = readOptionalEnv(source, "CUSTOM_LLM_BASE_URL");
  if (customBaseUrl !== undefined) config.customBaseUrl = customBaseUrl;

  const customApiKey = readOptionalEnv(source, "CUSTOM_LLM_API_KEY");
  if (customApiKey !== undefined) config.customApiKey = customApiKey;

  if (customModel !== undefined) config.customModel = customModel;

  return config;
}

export function estimateLlmCostUsd(
  provider: LlmProviderName,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number | undefined {
  if (provider === "ollama") {
    return 0;
  }

  const pricing = MODEL_PRICING_USD_PER_MILLION[model];
  if (!pricing) {
    return undefined;
  }

  const inputCost = (inputTokens / 1_000_000) * pricing.inputPerMillionUsd;
  const outputCost = (outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
  return Number((inputCost + outputCost).toFixed(8));
}
