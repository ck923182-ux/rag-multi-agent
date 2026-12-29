import type { AgentStatus, AgentType } from "../agents/index.js";

export type SpanStatus = "ok" | "error";

export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  tenantId?: string;
  status: SpanStatus;
  attributes: Record<string, unknown>;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  errorMessage?: string;
}

export interface LatencySummary {
  count: number;
  minMs: number;
  maxMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface AgentTypeMetrics {
  totalRuns: number;
  completed: number;
  needsFallback: number;
  failed: number;
  skipped: number;
  latency: LatencySummary;
}

export interface AgentMetricsSnapshot {
  totalRuns: number;
  completed: number;
  needsFallback: number;
  failed: number;
  skipped: number;
  latency: LatencySummary;
  byAgentType: Partial<Record<AgentType, AgentTypeMetrics>>;
}

export interface SearchMetricsSnapshot {
  totalSearches: number;
  fallbackCount: number;
  emptyResultCount: number;
  lowConfidenceCount: number;
  avgConfidence: number;
  latency: LatencySummary;
  byProfile: Record<string, number>;
}

export interface LlmModelUsageSnapshot {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface LlmMetricsSnapshot {
  totalCalls: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedInputTokens: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  latency: LatencySummary;
  byProviderModel: Record<string, LlmModelUsageSnapshot>;
}

export interface ToolMetricsSnapshot {
  totalCalls: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  latency: LatencySummary;
}

export type ErrorSource = "agent" | "search" | "llm" | "tool" | "orchestrator" | "system";

export interface ErrorRecord {
  timestamp: string;
  tenantId?: string;
  traceId?: string;
  source: ErrorSource;
  code: string;
  message: string;
  metadata: Record<string, unknown>;
}

export interface ErrorSummarySnapshot {
  totalErrors: number;
  bySource: Partial<Record<ErrorSource, number>>;
  byCode: Record<string, number>;
  recent: ErrorRecord[];
}

export interface ObservabilitySnapshot {
  generatedAt: string;
  tenantId?: string;
  agents: AgentMetricsSnapshot;
  search: SearchMetricsSnapshot;
  llm: LlmMetricsSnapshot;
  tools: ToolMetricsSnapshot;
  errors: ErrorSummarySnapshot;
}

export interface AgentRunObservation {
  tenantId?: string;
  traceId?: string;
  agentType: AgentType;
  status: AgentStatus | "skipped";
  latencyMs: number;
  errorMessage?: string;
}

export interface SearchObservation {
  tenantId?: string;
  traceId?: string;
  profile: string;
  latencyMs: number;
  resultCount: number;
  confidence: number;
  usedFallback: boolean;
  isLowConfidence: boolean;
}
