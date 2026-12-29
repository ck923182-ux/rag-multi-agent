import { performance } from "node:perf_hooks";

import type {
  LlmGenerateRequest,
  LlmGenerateResponse,
  LlmProvider,
  LlmProviderName,
} from "../llm.types.js";

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

export interface OpenAiProviderConfig {
  apiKey?: string;
  defaultModel?: string;
  baseUrl?: string;
  /** Set to "openai_compatible" for Groq, OpenRouter, Together, Mistral, DeepSeek, LM Studio, vLLM, etc. */
  providerName?: Extract<LlmProviderName, "openai" | "openai_compatible">;
  extraHeaders?: Record<string, string>;
  fetchFn?: typeof fetch;
}

interface OpenAiChatResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: {
      cached_tokens?: number;
    };
  };
}

/**
 * Phase 10.3 — OpenAI & OpenAI-Compatible Provider
 *
 * Works with OpenAI directly AND any free/custom OpenAI-compatible endpoint
 * (Groq, OpenRouter, Together AI, Mistral, DeepSeek, LM Studio, vLLM).
 */
export class OpenAiProvider implements LlmProvider {
  readonly name: Extract<LlmProviderName, "openai" | "openai_compatible">;
  readonly defaultModel: string;

  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchFn: typeof fetch;

  constructor(config: OpenAiProviderConfig = {}) {
    const providerName = config.providerName ?? "openai";
    const apiKey = config.apiKey?.trim();

    if (providerName === "openai" && !apiKey) {
      throw new Error("OPENAI_API_KEY is required for OpenAiProvider.");
    }

    this.name = providerName;
    this.apiKey = apiKey || undefined;
    this.defaultModel = config.defaultModel?.trim() || DEFAULT_OPENAI_MODEL;
    this.baseUrl = (config.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.extraHeaders = { ...config.extraHeaders };
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    if (request.messages.length === 0) {
      throw new Error("LLM request must contain at least one message.");
    }

    const startedAt = performance.now();
    const model = request.model?.trim() || this.defaultModel;

    const body: Record<string, unknown> = {
      model,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    };

    if (request.temperature !== undefined) {
      body["temperature"] = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      body["max_tokens"] = request.maxTokens;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.extraHeaders,
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    const init: RequestInit = {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    };
    if (request.signal !== undefined) {
      init.signal = request.signal;
    }

    const endpoint = this.baseUrl.endsWith("/v1")
      ? `${this.baseUrl}/chat/completions`
      : `${this.baseUrl}/v1/chat/completions`;

    const response = await this.fetchFn(endpoint, init);
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `${this.name} API error (${response.status} ${response.statusText})${errorText ? `: ${errorText}` : ""}`,
      );
    }

    const payload = (await response.json()) as OpenAiChatResponse;
    const choice = payload.choices?.[0];
    const text = (choice?.message?.content ?? "").trim();

    const inputTokens = payload.usage?.prompt_tokens ?? 0;
    const outputTokens = payload.usage?.completion_tokens ?? 0;
    const totalTokens = payload.usage?.total_tokens ?? inputTokens + outputTokens;

    const result: LlmGenerateResponse = {
      provider: this.name,
      model: payload.model ?? model,
      text,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens,
        ...(payload.usage?.prompt_tokens_details?.cached_tokens !== undefined
          ? { cachedInputTokens: payload.usage.prompt_tokens_details.cached_tokens }
          : {}),
      },
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };

    if (choice?.finish_reason) {
      result.finishReason = choice.finish_reason;
    }
    if (payload.id !== undefined) {
      result.providerRequestId = payload.id;
    }

    return result;
  }
}
