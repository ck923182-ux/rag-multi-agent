import { performance } from "node:perf_hooks";

import type {
  LlmGenerateRequest,
  LlmGenerateResponse,
  LlmProvider,
} from "../llm.types.js";

const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";
const DEFAULT_OLLAMA_MODEL = "qwen3:4b";

export interface OllamaProviderConfig {
  baseUrl?: string;
  defaultModel?: string;
  /** Disable Qwen3 thinking blocks in output (passes think: false when supported). Defaults to true. */
  disableThinking?: boolean;
  /** Strip any `<think>...</think>` blocks returned inside message.content. Defaults to true. */
  stripThinkingTags?: boolean;
  fetchFn?: typeof fetch;
}

interface OllamaChatResponse {
  model?: string;
  done_reason?: string;
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
  };
  prompt_eval_count?: number;
  eval_count?: number;
}

function stripThinkBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

/**
 * Local Ollama Provider (Free local LLM testing — default model: qwen3:4b)
 *
 * Calls Ollama's `/api/chat` endpoint with `stream: false`.
 * Cost is always $0 because inference runs locally.
 */
export class OllamaProvider implements LlmProvider {
  readonly name = "ollama" as const;
  readonly defaultModel: string;

  private readonly baseUrl: string;
  private readonly disableThinking: boolean;
  private readonly stripThinkingTags: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(config: OllamaProviderConfig = {}) {
    this.baseUrl = (config.baseUrl?.trim() || DEFAULT_OLLAMA_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.defaultModel = config.defaultModel?.trim() || DEFAULT_OLLAMA_MODEL;
    this.disableThinking = config.disableThinking ?? true;
    this.stripThinkingTags = config.stripThinkingTags ?? true;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    if (request.messages.length === 0) {
      throw new Error("LLM request must contain at least one message.");
    }

    const startedAt = performance.now();
    const model = request.model?.trim() || this.defaultModel;

    const options: Record<string, unknown> = {};
    if (request.temperature !== undefined) {
      options["temperature"] = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      options["num_predict"] = request.maxTokens;
    }

    const body: Record<string, unknown> = {
      model,
      stream: false,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    };

    if (this.disableThinking) {
      body["think"] = false;
    }
    if (Object.keys(options).length > 0) {
      body["options"] = options;
    }

    const init: RequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
    if (request.signal !== undefined) {
      init.signal = request.signal;
    }

    const response = await this.fetchFn(`${this.baseUrl}/api/chat`, init);
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Ollama API error (${response.status} ${response.statusText})${errorText ? `: ${errorText}` : ""}`,
      );
    }

    const payload = (await response.json()) as OllamaChatResponse;
    const rawText = payload.message?.content ?? "";
    const text = this.stripThinkingTags
      ? stripThinkBlocks(rawText)
      : rawText.trim();

    const inputTokens = payload.prompt_eval_count ?? 0;
    const outputTokens = payload.eval_count ?? 0;

    const result: LlmGenerateResponse = {
      provider: this.name,
      model: payload.model ?? model,
      text,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      estimatedCost: 0,
      currency: "USD",
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };

    if (payload.done_reason !== undefined) {
      result.finishReason = payload.done_reason;
    }

    return result;
  }

  /**
   * Checks whether the local Ollama server is reachable and lists available model names.
   */
  async listModels(signal?: AbortSignal): Promise<string[]> {
    const init: RequestInit = { method: "GET" };
    if (signal !== undefined) {
      init.signal = signal;
    }

    const response = await this.fetchFn(`${this.baseUrl}/api/tags`, init);
    if (!response.ok) {
      throw new Error(
        `Ollama /api/tags failed (${response.status} ${response.statusText}).`,
      );
    }

    const payload = (await response.json()) as {
      models?: Array<{ name?: string }>;
    };
    return (payload.models ?? [])
      .map((model) => model.name ?? "")
      .filter(Boolean);
  }
}
