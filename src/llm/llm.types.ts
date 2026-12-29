export type LlmProviderName =
  | "ollama"
  | "claude"
  | "openai"
  | "gemini"
  | "openai_compatible";

export type LlmRole = "system" | "user" | "assistant";

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmGenerateRequest {
  messages: LlmMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  tenantId?: string;
  agentId?: string;
  agentRunId?: string;
  metadata?: Record<string, unknown>;
}

export interface LlmTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens?: number;
}

export interface LlmGenerateResponse {
  provider: LlmProviderName;
  model: string;
  text: string;
  usage: LlmTokenUsage;
  finishReason?: string;
  providerRequestId?: string;
  latencyMs: number;
  estimatedCost?: number;
  currency?: string;
}

export interface LlmModelPricing {
  /** Cost per 1,000,000 input tokens in USD. */
  inputPerMillionUsd: number;
  /** Cost per 1,000,000 output tokens in USD. */
  outputPerMillionUsd: number;
}

export interface LlmProvider {
  readonly name: LlmProviderName;
  readonly defaultModel: string;
  generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse>;
}

export type LlmCallStatus = "succeeded" | "failed" | "cancelled";

export interface LlmCallLogRecord {
  tenantId?: string;
  agentId?: string;
  agentRunId?: string;
  provider: LlmProviderName;
  model: string;
  status: LlmCallStatus;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  estimatedCost?: number;
  currency?: string;
  latencyMs: number;
  providerRequestId?: string;
  errorCode?: string;
  errorMessage?: string;
  metadata: Record<string, unknown>;
  startedAt: string;
  completedAt: string;
}

export interface LlmCallLogger {
  log(record: LlmCallLogRecord): Promise<void>;
}
