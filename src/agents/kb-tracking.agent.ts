import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import type { SearchEvidenceOutput } from "../search/index.js";

import type { Agent, AgentRequest, AgentResponse } from "./agent.types.js";
import type {
  KbTrackingData,
  KbTrackingEvent,
  KbTrackingEventSink,
  KbTrackingEventType,
  KbTrackingSeverity,
} from "./kb-tracking.types.js";

const DEFAULT_MAX_IN_MEMORY_EVENTS = 1000;
const MAX_TOP_CHUNK_IDS = 5;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isSearchEvidenceOutput(value: unknown): value is SearchEvidenceOutput {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Partial<SearchEvidenceOutput>;
  return (
    candidate.schemaVersion === "1.0" &&
    Array.isArray(candidate.items) &&
    typeof candidate.quality === "object" &&
    candidate.quality !== null &&
    typeof candidate.metadata === "object" &&
    candidate.metadata !== null
  );
}

/**
 * Default in-memory sink for Phase 6.5 before Phase 12 (KB Intelligence)
 * adds durable PostgreSQL kb_events persistence.
 */
export class InMemoryKbTrackingEventSink implements KbTrackingEventSink {
  private readonly events: KbTrackingEvent[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents: number = DEFAULT_MAX_IN_MEMORY_EVENTS) {
    if (!Number.isInteger(maxEvents) || maxEvents < 1) {
      throw new Error("maxEvents must be a positive integer.");
    }
    this.maxEvents = maxEvents;
  }

  async record(event: KbTrackingEvent): Promise<void> {
    if (this.events.length >= this.maxEvents) {
      this.events.shift();
    }
    this.events.push(event);
  }

  getEvents(tenantId?: string): KbTrackingEvent[] {
    if (tenantId === undefined) {
      return [...this.events];
    }
    return this.events.filter((event) => event.tenantId === tenantId);
  }

  clear(): void {
    this.events.length = 0;
  }
}

export interface KbTrackingAgentOptions {
  /** Also emit events for well-covered queries. Defaults to false. */
  recordCoveredQueries?: boolean;
}

/**
 * Phase 6.5 — KB Tracking Agent
 *
 * Inspects Phase 5.6 SearchEvidenceOutput (passed via request.context.evidence)
 * to detect unanswered queries, low-confidence answers, and fallback usage,
 * emitting structured KB gap tracking events to a pluggable sink.
 * No external API or LLM is used here.
 */
export class KbTrackingAgent implements Agent<KbTrackingData> {
  readonly type = "kb_tracking" as const;

  private readonly sink: KbTrackingEventSink;
  private readonly recordCoveredQueries: boolean;

  constructor(
    sink: KbTrackingEventSink = new InMemoryKbTrackingEventSink(),
    options: KbTrackingAgentOptions = {},
  ) {
    this.sink = sink;
    this.recordCoveredQueries = options.recordCoveredQueries ?? false;
  }

  async execute(
    request: AgentRequest,
  ): Promise<AgentResponse<KbTrackingData>> {
    this.validateRequest(request);

    const startedAt = performance.now();
    const tenantId = request.tenantId.trim();
    const query = request.query.trim();
    const warnings: string[] = [];

    const rawEvidence = request.context?.["evidence"];
    if (!isSearchEvidenceOutput(rawEvidence)) {
      warnings.push(
        "Missing or invalid context.evidence (expected Phase 5.6 SearchEvidenceOutput).",
      );
      return {
        agentType: this.type,
        status: "needs_fallback",
        tenantId,
        query,
        data: null,
        summary: "KB tracking skipped because SearchEvidenceOutput was not provided.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
      };
    }

    const evidence = rawEvidence;
    const reasons: string[] = [];
    let eventType: KbTrackingEventType;
    let severity: KbTrackingSeverity;

    if (!evidence.quality.hasEvidence) {
      eventType = "unanswered_query";
      severity = "action_required";
      reasons.push("No relevant knowledge base chunks were retrieved.");
    } else if (evidence.quality.isLowConfidence) {
      eventType = "low_confidence_query";
      severity = "warning";
      reasons.push(
        `Overall evidence confidence (${evidence.quality.overallConfidence.toFixed(4)}) is below threshold.`,
      );
    } else if (evidence.quality.usedFallback) {
      eventType = "fallback_used";
      severity = "warning";
      reasons.push("Search fallback strategy was required to retrieve evidence.");
    } else {
      eventType = "covered_query";
      severity = "info";
      reasons.push("Query is adequately covered by knowledge base evidence.");
    }

    if (evidence.quality.usedFallback && eventType !== "fallback_used") {
      reasons.push("Search fallback was also activated during retrieval.");
    }

    if (evidence.quality.truncated) {
      reasons.push("Evidence context was truncated to fit budget limits.");
    }

    const shouldRecord =
      eventType !== "covered_query" || this.recordCoveredQueries;

    const event: KbTrackingEvent = {
      eventId: randomUUID(),
      tenantId,
      query,
      eventType,
      severity,
      confidence: evidence.quality.overallConfidence,
      hasEvidence: evidence.quality.hasEvidence,
      isLowConfidence: evidence.quality.isLowConfidence,
      usedFallback: evidence.quality.usedFallback,
      uniqueDocumentCount: evidence.quality.uniqueDocumentCount,
      topChunkIds: evidence.items
        .slice(0, MAX_TOP_CHUNK_IDS)
        .map((item) => item.chunkId),
      reasons,
      recordedAt: new Date().toISOString(),
    };

    if (evidence.metadata.intent !== undefined) {
      event.intent = evidence.metadata.intent;
    }
    if (evidence.metadata.executedProfile !== undefined) {
      event.executedProfile = evidence.metadata.executedProfile;
    }

    const agentId = request.agentId ?? evidence.metadata.agentId;
    if (agentId !== undefined) {
      event.agentId = agentId;
    }

    const agentRunId = request.agentRunId ?? evidence.metadata.agentRunId;
    if (agentRunId !== undefined) {
      event.agentRunId = agentRunId;
    }

    try {
      if (shouldRecord) {
        await this.sink.record(event);
      }

      if (severity !== "info") {
        warnings.push(`${eventType}: ${reasons[0]}`);
      }

      const summary = shouldRecord
        ? `Recorded KB tracking event "${eventType}" (severity=${severity}, confidence=${event.confidence.toFixed(4)}).`
        : `Evaluated query as "${eventType}" (not recorded; recordCoveredQueries=false).`;

      return {
        agentType: this.type,
        status: "completed",
        tenantId,
        query,
        data: {
          recorded: shouldRecord,
          eventType,
          severity,
          event: shouldRecord ? event : null,
          reasons,
        },
        evidence,
        summary,
        confidence: 1,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);

      return {
        agentType: this.type,
        status: "failed",
        tenantId,
        query,
        data: null,
        evidence,
        summary: "KB tracking agent failed to record tracking event.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
        error: message,
      };
    }
  }

  private validateRequest(request: AgentRequest): void {
    if (!request.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!request.query.trim()) {
      throw new Error("Agent query cannot be empty.");
    }
  }
}

export const defaultKbTrackingSink = new InMemoryKbTrackingEventSink();
export const kbTrackingAgent = new KbTrackingAgent(defaultKbTrackingSink);
