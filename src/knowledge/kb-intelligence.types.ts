import type { KbTrackingEvent } from "../agents/index.js";

export interface QueryClusterSummary {
  normalizedQuery: string;
  sampleQuery: string;
  count: number;
  avgConfidence: number;
  firstSeenAt: string;
  lastSeenAt: string;
  eventTypes: KbTrackingEvent["eventType"][];
}

export interface KbDocumentFreshnessInput {
  documentId: string;
  title: string;
  sourceType: string;
  sourceUrl?: string | null;
  updatedAt: Date | string;
}

export type StaleSeverity = "warning" | "critical";

export interface StaleDocumentFinding {
  documentId: string;
  title: string;
  sourceType: string;
  sourceUrl: string | null;
  updatedAt: string;
  ageDays: number;
  severity: StaleSeverity;
  recommendedAction: string;
}

export type KbGapPriority = "low" | "medium" | "high";

export interface KbGapFinding {
  topicKey: string;
  topicLabel: string;
  queryCount: number;
  unansweredCount: number;
  lowConfidenceCount: number;
  avgConfidence: number;
  priority: KbGapPriority;
  sampleQueries: string[];
  lastSeenAt: string;
}

export interface ArticleSuggestion {
  suggestedTitle: string;
  topicKey: string;
  priority: KbGapPriority;
  reason: string;
  targetQuestions: string[];
  outline: string[];
  recommendedAction: "create_article" | "update_existing_article";
}

export interface KbIntelligenceReport {
  generatedAt: string;
  tenantId: string;
  totalEventsAnalyzed: number;
  unansweredQueries: QueryClusterSummary[];
  lowConfidenceQueries: QueryClusterSummary[];
  staleDocuments: StaleDocumentFinding[];
  gaps: KbGapFinding[];
  suggestions: ArticleSuggestion[];
}

export interface KbIntelligenceOptions {
  /** Number of days before a document is flagged as stale. Defaults to 90. */
  staleAfterDays?: number;
  /** Number of days before a stale document escalates to critical. Defaults to 180. */
  criticalStaleAfterDays?: number;
  /** Override current timestamp (useful for deterministic tests). */
  now?: Date;
}
