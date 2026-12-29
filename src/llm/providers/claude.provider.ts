import { performance } from "node:perf_hooks";

import type {
  LlmGenerateRequest,
  LlmGenerateResponse,
  LlmProvider,
} from "../llm.types.js";

const DEFAULT_CLAUDE_BASE_URL = "https://api.anthropic.com";
const DEFAULT_CLAUDE_MODEL = "claude-3-5-sonnet-latest";
const DEFAULT_MAX_TOKENS = 1024;
const ANTHROPIC_VERSION = "2023-06-01";

export interface ClaudeProviderConfig {
  apiKey: string;
  defaultModel?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

interface AnthropicResponse {
  id?: string;
  model?: string;
  stop_reason?: string;
  content?: Array<{ type: string; text?: string }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

/**
 * Phase 10.2 — Anthropic Claude Provider
 *
 * Calls Anthropic's Messages API (`/v1/messages`) via native fetch.
 */
export class ClaudeProvider implements LlmProvider {
  readonly name = "claude" as const;
  readonly defaultModel: string;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: ClaudeProviderConfig) {
    const apiKey = config.apiKey.trim();
    if (!apiKey) {
      throw new Error("ANTHROPIC_API_KEY is required for ClaudeProvider.");
    }

    this.apiKey = apiKey;
    this.defaultModel = config.defaultModel?.trim() || DEFAULT_CLAUDE_MODEL;
    this.baseUrl = (config.baseUrl?.trim() || DEFAULT_CLAUDE_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    if (request.messages.length === 0) {
      throw new Error("LLM request must contain at least one message.");
    }

    const startedAt = performance.now();
    const model = request.model?.trim() || this.defaultModel;

    const systemParts: string[] = [];
    const messages: Array<{ role: "user" | "assistant"; content: string }> = [];

    for (const message of request.messages) {
      if (message.role === "system") {
        systemParts.push(message.content);
      } else {
        messages.push({ role: message.role, content: message.content });
      }
    }

    const body: Record<string, unknown> = {
      model,
      max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages,
    };

    if (systemParts.length > 0) {
      body["system"] = systemParts.join("\n\n");
    }
    if (request.temperature !== undefined) {
      body["temperature"] = request.temperature;
    }

    const init: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
    };
    if (request.signal !== undefined) {
      init.signal = request.signal;
    }

    const response = await this.fetchFn(`${this.baseUrl}/v1/messages`, init);
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Claude API error (${response.status} ${response.statusText})${errorText ? `: ${errorText}` : ""}`,
      );
    }

    const payload = (await response.json()) as AnthropicResponse;
    const text = (payload.content ?? [])
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text ?? "")
      .join("")
      .trim();

    const inputTokens = payload.usage?.input_tokens ?? 0;
    const outputTokens = payload.usage?.output_tokens ?? 0;

    const result: LlmGenerateResponse = {
      provider: this.name,
      model: payload.model ?? model,
      text,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        ...(payload.usage?.cache_read_input_tokens !== undefined
          ? { cachedInputTokens: payload.usage.cache_read_input_tokens }
          : {}),
      },
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };

    if (payload.stop_reason !== undefined) {
      result.finishReason = payload.stop_reason;
    }
    if (payload.id !== undefined) {
      result.providerRequestId = payload.id;
    }

    return result;
  }
}
