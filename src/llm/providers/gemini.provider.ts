import { performance } from "node:perf_hooks";

import type {
  LlmGenerateRequest,
  LlmGenerateResponse,
  LlmProvider,
} from "../llm.types.js";

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_GEMINI_MODEL = "gemini-2.0-flash";

export interface GeminiProviderConfig {
  apiKey: string;
  defaultModel?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

interface GeminiResponse {
  modelVersion?: string;
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
  };
}

/**
 * Phase 10.4 — Google Gemini Provider
 *
 * Calls the Gemini REST API (`generateContent`) via native fetch using
 * the `x-goog-api-key` header (keeps API key out of URLs and logs).
 */
export class GeminiProvider implements LlmProvider {
  readonly name = "gemini" as const;
  readonly defaultModel: string;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: GeminiProviderConfig) {
    const apiKey = config.apiKey.trim();
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required for GeminiProvider.");
    }

    this.apiKey = apiKey;
    this.defaultModel = config.defaultModel?.trim() || DEFAULT_GEMINI_MODEL;
    this.baseUrl = (config.baseUrl?.trim() || DEFAULT_GEMINI_BASE_URL).replace(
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
    const contents: Array<{
      role: "user" | "model";
      parts: Array<{ text: string }>;
    }> = [];

    for (const message of request.messages) {
      if (message.role === "system") {
        systemParts.push(message.content);
      } else {
        contents.push({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: message.content }],
        });
      }
    }

    const body: Record<string, unknown> = { contents };
    if (systemParts.length > 0) {
      body["systemInstruction"] = {
        parts: [{ text: systemParts.join("\n\n") }],
      };
    }

    const generationConfig: Record<string, unknown> = {};
    if (request.temperature !== undefined) {
      generationConfig["temperature"] = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      generationConfig["maxOutputTokens"] = request.maxTokens;
    }
    if (Object.keys(generationConfig).length > 0) {
      body["generationConfig"] = generationConfig;
    }

    const init: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify(body),
    };
    if (request.signal !== undefined) {
      init.signal = request.signal;
    }

    const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await this.fetchFn(url, init);

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Gemini API error (${response.status} ${response.statusText})${errorText ? `: ${errorText}` : ""}`,
      );
    }

    const payload = (await response.json()) as GeminiResponse;
    const candidate = payload.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();

    const inputTokens = payload.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = payload.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens =
      payload.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens;

    const result: LlmGenerateResponse = {
      provider: this.name,
      model: payload.modelVersion ?? model,
      text,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens,
        ...(payload.usageMetadata?.cachedContentTokenCount !== undefined
          ? { cachedInputTokens: payload.usageMetadata.cachedContentTokenCount }
          : {}),
      },
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };

    if (candidate?.finishReason !== undefined) {
      result.finishReason = candidate.finishReason;
    }

    return result;
  }
}
