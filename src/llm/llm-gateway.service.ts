import { performance } from "node:perf_hooks";

import { executeModelWithFallback } from "../reliability/fallback-chain.js";
import type { ModelCandidate } from "../reliability/fallback-chain.js";
import type { RetryPolicy } from "../reliability/reliability.types.js";

import {
  estimateLlmCostUsd,
  loadLlmEnvConfig,
} from "./llm.config.js";
import type { LlmFallbackTarget, LlmGatewayEnvConfig } from "./llm.config.js";
import type {
  LlmCallLogRecord,
  LlmCallLogger,
  LlmGenerateRequest,
  LlmGenerateResponse,
  LlmProvider,
  LlmProviderName,
} from "./llm.types.js";
import { ClaudeProvider } from "./providers/claude.provider.js";
import { GeminiProvider } from "./providers/gemini.provider.js";
import { OllamaProvider } from "./providers/ollama.provider.js";
import { OpenAiProvider } from "./providers/openai.provider.js";

export interface LlmGatewayOptions {
  defaultProvider?: LlmProviderName;
  defaultModel?: string;
  fallbackTargets?: LlmFallbackTarget[];
  timeoutMs?: number;
  retry?: RetryPolicy;
  logger?: LlmCallLogger;
}

export interface LlmGatewayGenerateOptions {
  /** Primary provider override for this call. */
  provider?: LlmProviderName;
  /** Primary model override for this call. */
  model?: string;
  /** Ordered fallback chain override for this call. */
  fallbackTargets?: LlmFallbackTarget[];
  /** Disable automatic fallbacks for this call. */
  disableFallback?: boolean;
  timeoutMs?: number;
}

/**
 * Phase 10.5 — Unified LLM Gateway
 *
 * Manages all registered LLM providers (Ollama local, Claude, OpenAI, Gemini,
 * and any free/custom OpenAI-compatible provider like Groq/OpenRouter/Together).
 * Integrates directly with Phase 9 Retry + Timeout + Model Fallback and exposes
 * an LlmCallLogger hook aligned with the `llm_calls` table for Phase 11.
 */
export class LlmGatewayService {
  private readonly providers = new Map<LlmProviderName, LlmProvider>();
  private readonly defaultProvider: LlmProviderName | undefined;
  private readonly defaultModel: string | undefined;
  private readonly fallbackTargets: LlmFallbackTarget[];
  private readonly timeoutMs: number | undefined;
  private readonly retry: RetryPolicy | undefined;
  private readonly logger: LlmCallLogger | undefined;

  constructor(
    initialProviders: readonly LlmProvider[] = [],
    options: LlmGatewayOptions = {},
  ) {
    for (const provider of initialProviders) {
      this.providers.set(provider.name, provider);
    }

    this.defaultProvider = options.defaultProvider;
    this.defaultModel = options.defaultModel;
    this.fallbackTargets = [...(options.fallbackTargets ?? [])];
    this.timeoutMs = options.timeoutMs;
    this.retry = options.retry;
    this.logger = options.logger;
  }

  registerProvider(provider: LlmProvider): void {
    this.providers.set(provider.name, provider);
  }

  getProvider(name: LlmProviderName): LlmProvider | undefined {
    return this.providers.get(name);
  }

  listProviders(): LlmProviderName[] {
    return [...this.providers.keys()];
  }

  async generate(
    request: LlmGenerateRequest,
    options: LlmGatewayGenerateOptions = {},
  ): Promise<LlmGenerateResponse> {
    if (request.messages.length === 0) {
      throw new Error("LLM request must contain at least one message.");
    }

    const primaryProviderName =
      options.provider ??
      this.defaultProvider ??
      this.listProviders()[0];

    if (!primaryProviderName) {
      throw new Error(
        "No LLM provider is registered. Configure Ollama or an API key in .env.",
      );
    }

    const primaryProvider = this.providers.get(primaryProviderName);
    if (!primaryProvider) {
      throw new Error(
        `LLM provider "${primaryProviderName}" is not configured or missing its API key.`,
      );
    }

    const primaryModel =
      options.model ??
      request.model ??
      this.defaultModel ??
      primaryProvider.defaultModel;

    const candidates: ModelCandidate[] = [
      { provider: primaryProviderName, model: primaryModel },
    ];

    if (!options.disableFallback) {
      const fallbacks = options.fallbackTargets ?? this.fallbackTargets;
      for (const target of fallbacks) {
        const isDuplicate =
          target.provider === primaryProviderName &&
          target.model === primaryModel;
        if (!isDuplicate && this.providers.has(target.provider)) {
          candidates.push({
            provider: target.provider,
            model: target.model,
          });
        }
      }
    }

    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const fallbackOptions: {
      retry?: RetryPolicy;
      timeoutMs?: number;
    } = {};
    if (this.retry !== undefined) {
      fallbackOptions.retry = this.retry;
    }
    if (timeoutMs !== undefined && timeoutMs > 0) {
      fallbackOptions.timeoutMs = timeoutMs;
    }

    const chainResult = await executeModelWithFallback(
      candidates,
      async (candidate, signal) => {
        const provider = this.providers.get(
          candidate.provider as LlmProviderName,
        );
        if (!provider) {
          throw new Error(
            `LLM provider "${candidate.provider}" is not registered.`,
          );
        }

        const startedAt = new Date().toISOString();
        const attemptStart = performance.now();

        const providerRequest: LlmGenerateRequest = {
          ...request,
          model: candidate.model,
        };
        const activeSignal = signal ?? request.signal;
        if (activeSignal !== undefined) {
          providerRequest.signal = activeSignal;
        }

        try {
          const response = await provider.generate(providerRequest);

          // Fill in estimatedCost if provider did not supply one.
          if (response.estimatedCost === undefined) {
            const cost = estimateLlmCostUsd(
              response.provider,
              response.model,
              response.usage.inputTokens,
              response.usage.outputTokens,
            );
            if (cost !== undefined) {
              response.estimatedCost = cost;
              response.currency = "USD";
            }
          }

          await this.emitLog(request, response, startedAt);
          return response;
        } catch (error) {
          const isCancelled = Boolean(activeSignal?.aborted);
          const logRecord: LlmCallLogRecord = {
            provider: provider.name,
            model: candidate.model,
            status: isCancelled ? "cancelled" : "failed",
            latencyMs: Math.max(0, Math.round(performance.now() - attemptStart)),
            errorCode: isCancelled ? "CANCELLED" : "LLM_PROVIDER_ERROR",
            errorMessage: error instanceof Error ? error.message : String(error),
            metadata: request.metadata ?? {},
            startedAt,
            completedAt: new Date().toISOString(),
          };
          if (request.tenantId !== undefined) logRecord.tenantId = request.tenantId;
          if (request.agentId !== undefined) logRecord.agentId = request.agentId;
          if (request.agentRunId !== undefined) logRecord.agentRunId = request.agentRunId;
          await this.safeLog(logRecord);
          throw error;
        }
      },
      fallbackOptions,
    );

    return chainResult.value;
  }

  private async emitLog(
    request: LlmGenerateRequest,
    response: LlmGenerateResponse,
    startedAt: string,
  ): Promise<void> {
    if (!this.logger) return;

    const record: LlmCallLogRecord = {
      provider: response.provider,
      model: response.model,
      status: "succeeded",
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      latencyMs: response.latencyMs,
      metadata: request.metadata ?? {},
      startedAt,
      completedAt: new Date().toISOString(),
    };

    if (request.tenantId !== undefined) record.tenantId = request.tenantId;
    if (request.agentId !== undefined) record.agentId = request.agentId;
    if (request.agentRunId !== undefined) record.agentRunId = request.agentRunId;
    if (response.usage.cachedInputTokens !== undefined) {
      record.cachedInputTokens = response.usage.cachedInputTokens;
    }
    if (response.estimatedCost !== undefined) {
      record.estimatedCost = response.estimatedCost;
    }
    if (response.currency !== undefined) {
      record.currency = response.currency;
    }
    if (response.providerRequestId !== undefined) {
      record.providerRequestId = response.providerRequestId;
    }

    await this.safeLog(record);
  }

  private async safeLog(record: LlmCallLogRecord): Promise<void> {
    if (!this.logger) return;
    try {
      await this.logger.log(record);
    } catch {
      // Never let audit logging failure interrupt LLM generation.
    }
  }
}

/**
 * Builds an LlmGatewayService from environment variables.
 * Always registers local Ollama (`qwen3:4b` by default) and registers Claude,
 * OpenAI, Gemini, and custom OpenAI-compatible providers whenever configured.
 */
export function createLlmGatewayFromEnv(
  config: LlmGatewayEnvConfig = loadLlmEnvConfig(),
  logger?: LlmCallLogger,
): LlmGatewayService {
  const providers: LlmProvider[] = [
    new OllamaProvider({
      baseUrl: config.ollamaBaseUrl,
      defaultModel: config.ollamaModel,
    }),
  ];

  if (config.anthropicApiKey) {
    providers.push(new ClaudeProvider({ apiKey: config.anthropicApiKey }));
  }

  if (config.openaiApiKey) {
    providers.push(new OpenAiProvider({ apiKey: config.openaiApiKey }));
  }

  if (config.geminiApiKey) {
    providers.push(new GeminiProvider({ apiKey: config.geminiApiKey }));
  }

  if (config.customBaseUrl) {
    const customConfig: {
      baseUrl: string;
      providerName: "openai_compatible";
      apiKey?: string;
      defaultModel?: string;
    } = {
      baseUrl: config.customBaseUrl,
      providerName: "openai_compatible",
    };
    if (config.customApiKey !== undefined) {
      customConfig.apiKey = config.customApiKey;
    }
    if (config.customModel !== undefined) {
      customConfig.defaultModel = config.customModel;
    }
    providers.push(new OpenAiProvider(customConfig));
  }

  const options: LlmGatewayOptions = {
    defaultProvider: config.provider,
    defaultModel: config.model,
    fallbackTargets: config.fallbackTargets,
    retry: {
      maxAttempts: Math.max(1, config.maxRetries + 1),
    },
  };
  if (config.timeoutMs > 0) {
    options.timeoutMs = config.timeoutMs;
  }
  if (logger !== undefined) {
    options.logger = logger;
  }

  return new LlmGatewayService(providers, options);
}

export const llmGateway = createLlmGatewayFromEnv();
