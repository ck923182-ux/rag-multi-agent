import type { AgentType } from "../agents/index.js";
import type { LlmCallLogRecord, LlmCallLogger } from "../llm/index.js";
import type { OrchestratorOutput } from "../orchestrator/index.js";
import type { SearchEvidenceOutput } from "../search/index.js";
import type {
  ToolExecutionLogger,
  ToolExecutionRecord,
} from "../tools/index.js";

import type {
  AgentMetricsSnapshot,
  AgentRunObservation,
  AgentTypeMetrics,
  ErrorRecord,
  ErrorSource,
  ErrorSummarySnapshot,
  LatencySummary,
  LlmMetricsSnapshot,
  LlmModelUsageSnapshot,
  ObservabilitySnapshot,
  SearchMetricsSnapshot,
  SearchObservation,
  ToolMetricsSnapshot,
} from "./observability.types.js";

const DEFAULT_MAX_RECORDS = 5000;
const DEFAULT_RECENT_ERRORS_LIMIT = 20;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round8(value: number): number {
  return Math.round(value * 100_000_000) / 100_000_000;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return round2(sorted[idx]!);
}

/**
 * Phase 11.6 — Latency Summary Calculator (min, max, avg, p50, p95, p99)
 */
export function computeLatencySummary(samples: readonly number[]): LatencySummary {
  if (samples.length === 0) {
    return {
      count: 0,
      minMs: 0,
      maxMs: 0,
      avgMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
    };
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);

  return {
    count: sorted.length,
    minMs: round2(sorted[0]!),
    maxMs: round2(sorted[sorted.length - 1]!),
    avgMs: round2(sum / sorted.length),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
  };
}

function pushBounded<T>(list: T[], item: T, maxSize: number): void {
  if (list.length >= maxSize) {
    list.shift();
  }
  list.push(item);
}

interface StoredToolRun {
  tenantId?: string;
  status: ToolExecutionRecord["status"];
  latencyMs: number;
}

/**
 * Phases 11.2–11.7 — Unified Metrics & Error Tracking Collector
 *
 * Collects tenant-filterable metrics for:
 *   11.2 Agent runs
 *   11.3 Search executions
 *   11.4 LLM token usage
 *   11.5 Estimated LLM cost (USD)
 *   11.6 Latency percentiles (p50/p95/p99)
 *   11.7 Structured error tracking
 *
 * Plugs directly into Phase 8 `ToolExecutionLogger`, Phase 10 `LlmCallLogger`,
 * and Phase 7 `OrchestratorOutput`.
 */
export class MetricsService {
  private readonly agentRuns: AgentRunObservation[] = [];
  private readonly searches: SearchObservation[] = [];
  private readonly llmCalls: LlmCallLogRecord[] = [];
  private readonly toolRuns: StoredToolRun[] = [];
  private readonly errors: ErrorRecord[] = [];
  private readonly maxRecords: number;

  constructor(maxRecords: number = DEFAULT_MAX_RECORDS) {
    if (!Number.isInteger(maxRecords) || maxRecords < 1) {
      throw new Error("maxRecords must be a positive integer.");
    }
    this.maxRecords = maxRecords;
  }

  recordAgentRun(observation: AgentRunObservation): void {
    pushBounded(this.agentRuns, observation, this.maxRecords);

    if (observation.status === "failed") {
      const errorInput: {
        tenantId?: string;
        traceId?: string;
        source: ErrorSource;
        code: string;
        message: string;
        metadata: Record<string, unknown>;
      } = {
        source: "agent",
        code: `AGENT_${observation.agentType.toUpperCase()}_FAILED`,
        message: observation.errorMessage ?? `Agent "${observation.agentType}" failed.`,
        metadata: { agentType: observation.agentType },
      };
      if (observation.tenantId !== undefined) errorInput.tenantId = observation.tenantId;
      if (observation.traceId !== undefined) errorInput.traceId = observation.traceId;
      this.recordError(errorInput);
    }
  }

  recordOrchestratorOutput(output: OrchestratorOutput): void {
    for (const step of output.stepResults) {
      const observation: AgentRunObservation = {
        tenantId: output.tenantId,
        traceId: output.requestId,
        agentType: step.agentType,
        status: step.status,
        latencyMs: step.durationMs,
      };
      if (step.response?.error !== undefined) {
        observation.errorMessage = step.response.error;
      }
      this.recordAgentRun(observation);

      if (step.response?.evidence) {
        this.recordEvidence(step.response.evidence, output.requestId);
      }
    }
  }

  recordSearch(observation: SearchObservation): void {
    pushBounded(this.searches, observation, this.maxRecords);
  }

  recordEvidence(evidence: SearchEvidenceOutput, traceId?: string): void {
    const observation: SearchObservation = {
      tenantId: evidence.tenantId,
      profile: evidence.metadata.executedProfile ?? evidence.metadata.plannedProfile ?? "unknown",
      latencyMs: evidence.metadata.retrievalLatencyMs ?? 0,
      resultCount: evidence.items.length,
      confidence: evidence.quality.overallConfidence,
      usedFallback: evidence.quality.usedFallback,
      isLowConfidence: evidence.quality.isLowConfidence,
    };
    const resolvedTraceId = traceId ?? evidence.metadata.requestId;
    if (resolvedTraceId !== undefined) {
      observation.traceId = resolvedTraceId;
    }
    this.recordSearch(observation);
  }

  recordLlmCall(record: LlmCallLogRecord): void {
    pushBounded(this.llmCalls, record, this.maxRecords);

    if (record.status === "failed") {
      const errorInput: {
        tenantId?: string;
        source: ErrorSource;
        code: string;
        message: string;
        metadata: Record<string, unknown>;
      } = {
        source: "llm",
        code: record.errorCode ?? "LLM_CALL_FAILED",
        message: record.errorMessage ?? `LLM call failed for ${record.provider}/${record.model}.`,
        metadata: {
          provider: record.provider,
          model: record.model,
        },
      };
      if (record.tenantId !== undefined) errorInput.tenantId = record.tenantId;
      this.recordError(errorInput);
    }
  }

  recordToolExecution(record: ToolExecutionRecord): void {
    pushBounded(
      this.toolRuns,
      {
        tenantId: record.tenantId,
        status: record.status,
        latencyMs: record.latencyMs,
      },
      this.maxRecords,
    );

    if (record.status === "failed") {
      this.recordError({
        tenantId: record.tenantId,
        source: "tool",
        code: record.errorCode ?? "TOOL_EXECUTION_FAILED",
        message: record.errorMessage ?? `Tool "${record.toolName}" failed.`,
        metadata: {
          toolName: record.toolName,
          toolVersion: record.toolVersion,
        },
      });
    }
  }

  recordError(input: {
    tenantId?: string;
    traceId?: string;
    source: ErrorSource;
    code: string;
    message: string;
    metadata?: Record<string, unknown>;
  }): void {
    const record: ErrorRecord = {
      timestamp: new Date().toISOString(),
      source: input.source,
      code: input.code,
      message: input.message,
      metadata: input.metadata ?? {},
    };
    if (input.tenantId !== undefined) record.tenantId = input.tenantId;
    if (input.traceId !== undefined) record.traceId = input.traceId;
    pushBounded(this.errors, record, this.maxRecords);
  }

  /** Plug directly into Phase 10 `createLlmGatewayFromEnv(config, metrics.createLlmCallLogger())`. */
  createLlmCallLogger(): LlmCallLogger {
    return {
      log: async (record) => {
        this.recordLlmCall(record);
      },
    };
  }

  /** Plug directly into Phase 8 `new ToolRegistryService({ logger: metrics.createToolExecutionLogger() })`. */
  createToolExecutionLogger(): ToolExecutionLogger {
    return {
      log: async (record) => {
        this.recordToolExecution(record);
      },
    };
  }

  getSnapshot(tenantId?: string): ObservabilitySnapshot {
    const snapshot: ObservabilitySnapshot = {
      generatedAt: new Date().toISOString(),
      agents: this.buildAgentSnapshot(tenantId),
      search: this.buildSearchSnapshot(tenantId),
      llm: this.buildLlmSnapshot(tenantId),
      tools: this.buildToolSnapshot(tenantId),
      errors: this.buildErrorSnapshot(tenantId),
    };
    if (tenantId !== undefined) {
      snapshot.tenantId = tenantId;
    }
    return snapshot;
  }

  reset(): void {
    this.agentRuns.length = 0;
    this.searches.length = 0;
    this.llmCalls.length = 0;
    this.toolRuns.length = 0;
    this.errors.length = 0;
  }

  private buildAgentSnapshot(tenantId?: string): AgentMetricsSnapshot {
    const rows =
      tenantId === undefined
        ? this.agentRuns
        : this.agentRuns.filter((r) => r.tenantId === tenantId);

    let completed = 0;
    let needsFallback = 0;
    let failed = 0;
    let skipped = 0;
    const allLatencies: number[] = [];

    const grouped = new Map<AgentType, AgentRunObservation[]>();

    for (const row of rows) {
      if (row.status === "completed") completed += 1;
      else if (row.status === "needs_fallback") needsFallback += 1;
      else if (row.status === "failed") failed += 1;
      else if (row.status === "skipped") skipped += 1;
      allLatencies.push(row.latencyMs);

      const list = grouped.get(row.agentType) ?? [];
      list.push(row);
      grouped.set(row.agentType, list);
    }

    const byAgentType: Partial<Record<AgentType, AgentTypeMetrics>> = {};
    for (const [agentType, agentRows] of grouped.entries()) {
      byAgentType[agentType] = {
        totalRuns: agentRows.length,
        completed: agentRows.filter((r) => r.status === "completed").length,
        needsFallback: agentRows.filter((r) => r.status === "needs_fallback").length,
        failed: agentRows.filter((r) => r.status === "failed").length,
        skipped: agentRows.filter((r) => r.status === "skipped").length,
        latency: computeLatencySummary(agentRows.map((r) => r.latencyMs)),
      };
    }

    return {
      totalRuns: rows.length,
      completed,
      needsFallback,
      failed,
      skipped,
      latency: computeLatencySummary(allLatencies),
      byAgentType,
    };
  }

  private buildSearchSnapshot(tenantId?: string): SearchMetricsSnapshot {
    const rows =
      tenantId === undefined
        ? this.searches
        : this.searches.filter((r) => r.tenantId === tenantId);

    let fallbackCount = 0;
    let emptyResultCount = 0;
    let lowConfidenceCount = 0;
    let confidenceSum = 0;
    const byProfile: Record<string, number> = {};

    for (const row of rows) {
      if (row.usedFallback) fallbackCount += 1;
      if (row.resultCount === 0) emptyResultCount += 1;
      if (row.isLowConfidence) lowConfidenceCount += 1;
      confidenceSum += row.confidence;
      byProfile[row.profile] = (byProfile[row.profile] ?? 0) + 1;
    }

    return {
      totalSearches: rows.length,
      fallbackCount,
      emptyResultCount,
      lowConfidenceCount,
      avgConfidence:
        rows.length > 0 ? Math.round((confidenceSum / rows.length) * 10000) / 10000 : 0,
      latency: computeLatencySummary(rows.map((r) => r.latencyMs)),
      byProfile,
    };
  }

  private buildLlmSnapshot(tenantId?: string): LlmMetricsSnapshot {
    const rows =
      tenantId === undefined
        ? this.llmCalls
        : this.llmCalls.filter((r) => r.tenantId === tenantId);

    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCachedInputTokens = 0;
    let totalEstimatedCostUsd = 0;
    const byProviderModel: Record<string, LlmModelUsageSnapshot> = {};

    for (const row of rows) {
      if (row.status === "succeeded") succeeded += 1;
      else if (row.status === "failed") failed += 1;
      else if (row.status === "cancelled") cancelled += 1;

      const inputTokens = row.inputTokens ?? 0;
      const outputTokens = row.outputTokens ?? 0;
      const cachedInputTokens = row.cachedInputTokens ?? 0;
      const cost = row.estimatedCost ?? 0;

      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCachedInputTokens += cachedInputTokens;
      totalEstimatedCostUsd += cost;

      const key = `${row.provider}/${row.model}`;
      const bucket = byProviderModel[key] ?? {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      bucket.calls += 1;
      bucket.inputTokens += inputTokens;
      bucket.outputTokens += outputTokens;
      bucket.cachedInputTokens += cachedInputTokens;
      bucket.totalTokens += inputTokens + outputTokens;
      bucket.estimatedCostUsd = round8(bucket.estimatedCostUsd + cost);
      byProviderModel[key] = bucket;
    }

    return {
      totalCalls: rows.length,
      succeeded,
      failed,
      cancelled,
      totalInputTokens,
      totalOutputTokens,
      totalCachedInputTokens,
      totalTokens: totalInputTokens + totalOutputTokens,
      totalEstimatedCostUsd: round8(totalEstimatedCostUsd),
      latency: computeLatencySummary(rows.map((r) => r.latencyMs)),
      byProviderModel,
    };
  }

  private buildToolSnapshot(tenantId?: string): ToolMetricsSnapshot {
    const rows =
      tenantId === undefined
        ? this.toolRuns
        : this.toolRuns.filter((r) => r.tenantId === tenantId);

    return {
      totalCalls: rows.length,
      succeeded: rows.filter((r) => r.status === "succeeded").length,
      failed: rows.filter((r) => r.status === "failed").length,
      cancelled: rows.filter((r) => r.status === "cancelled").length,
      latency: computeLatencySummary(rows.map((r) => r.latencyMs)),
    };
  }

  private buildErrorSnapshot(tenantId?: string): ErrorSummarySnapshot {
    const rows =
      tenantId === undefined
        ? this.errors
        : this.errors.filter((r) => r.tenantId === tenantId);

    const bySource: Partial<Record<ErrorSource, number>> = {};
    const byCode: Record<string, number> = {};

    for (const row of rows) {
      bySource[row.source] = (bySource[row.source] ?? 0) + 1;
      byCode[row.code] = (byCode[row.code] ?? 0) + 1;
    }

    return {
      totalErrors: rows.length,
      bySource,
      byCode,
      recent: rows.slice(-DEFAULT_RECENT_ERRORS_LIMIT),
    };
  }
}

export const metricsService = new MetricsService();
