import type { ProductionSearchProfile } from "../knowledge-base/search/index.js";
import type { QueryIntent } from "../search/index.js";

export type KbTrackingEventType =
  | "unanswered_query"
  | "low_confidence_query"
  | "fallback_used"
  | "covered_query";

export type KbTrackingSeverity = "info" | "warning" | "action_required";

export interface KbTrackingEvent {
  eventId: string;
  tenantId: string;
  query: string;
  eventType: KbTrackingEventType;
  severity: KbTrackingSeverity;
  confidence: number;
  hasEvidence: boolean;
  isLowConfidence: boolean;
  usedFallback: boolean;
  intent?: QueryIntent;
  executedProfile?: ProductionSearchProfile;
  uniqueDocumentCount: number;
  topChunkIds: string[];
  reasons: string[];
  agentId?: string;
  agentRunId?: string;
  recordedAt: string;
}

export interface KbTrackingData {
  recorded: boolean;
  eventType: KbTrackingEventType;
  severity: KbTrackingSeverity;
  event: KbTrackingEvent | null;
  reasons: string[];
}

export interface KbTrackingEventSink {
  record(event: KbTrackingEvent): Promise<void>;
}
