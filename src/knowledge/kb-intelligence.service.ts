import type { KbTrackingEvent } from "../agents/index.js";

import { kbEventStore } from "./kb-event-store.service.js";
import type { KbEventStoreService } from "./kb-event-store.service.js";
import type {
  ArticleSuggestion,
  KbDocumentFreshnessInput,
  KbGapFinding,
  KbGapPriority,
  KbIntelligenceOptions,
  KbIntelligenceReport,
  QueryClusterSummary,
  StaleDocumentFinding,
} from "./kb-intelligence.types.js";

const DEFAULT_STALE_AFTER_DAYS = 90;
const DEFAULT_CRITICAL_STALE_AFTER_DAYS = 180;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "can",
  "do",
  "does",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "please",
  "tell",
  "the",
  "this",
  "to",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
  "you",
  "your",
]);

function normalizeQuery(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTopicKeywords(raw: string): string[] {
  const normalized = normalizeQuery(raw);
  const tokens = normalized
    .split(" ")
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));

  const unique: string[] = [];
  for (const token of tokens) {
    if (!unique.includes(token)) {
      unique.push(token);
    }
  }
  return unique.sort();
}

function titleCase(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Phases 12.2–12.6 — KB Intelligence Service
 *
 * Analyzes tenant-scoped KB tracking events (Phase 12.1 / 6.5) and KB document
 * freshness metadata to surface unanswered queries, low-confidence queries,
 * stale content, prioritized KB gaps, and actionable article suggestions.
 */
export class KbIntelligenceService {
  constructor(
    private readonly eventStore: KbEventStoreService = kbEventStore,
  ) {}

  /** Phase 12.2 — Aggregate unanswered queries by normalized query text. */
  getUnansweredQueries(tenantId: string): QueryClusterSummary[] {
    const events = this.eventStore.listByTenant(tenantId, {
      eventType: "unanswered_query",
    });
    return this.aggregateQueryEvents(events);
  }

  /** Phase 12.3 — Aggregate low-confidence queries by normalized query text. */
  getLowConfidenceQueries(tenantId: string): QueryClusterSummary[] {
    const events = this.eventStore.listByTenant(tenantId, {
      eventType: "low_confidence_query",
    });
    return this.aggregateQueryEvents(events);
  }

  /** Phase 12.4 — Detect stale KB documents based on updatedAt age. */
  detectStaleDocuments(
    documents: readonly KbDocumentFreshnessInput[],
    options: KbIntelligenceOptions = {},
  ): StaleDocumentFinding[] {
    const staleAfterDays = options.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS;
    const criticalAfterDays =
      options.criticalStaleAfterDays ?? DEFAULT_CRITICAL_STALE_AFTER_DAYS;
    const nowMs = (options.now ?? new Date()).getTime();

    const findings: StaleDocumentFinding[] = [];

    for (const doc of documents) {
      const updatedDate =
        doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt);
      const updatedMs = updatedDate.getTime();
      if (!Number.isFinite(updatedMs)) {
        continue;
      }

      const ageDays = Math.floor(Math.max(0, nowMs - updatedMs) / MS_PER_DAY);
      if (ageDays < staleAfterDays) {
        continue;
      }

      const severity = ageDays >= criticalAfterDays ? "critical" : "warning";
      findings.push({
        documentId: doc.documentId,
        title: doc.title,
        sourceType: doc.sourceType,
        sourceUrl: doc.sourceUrl ?? null,
        updatedAt: updatedDate.toISOString(),
        ageDays,
        severity,
        recommendedAction:
          severity === "critical"
            ? `Urgently review and refresh "${doc.title}" (last updated ${ageDays} days ago).`
            : `Schedule a content review for "${doc.title}" (last updated ${ageDays} days ago).`,
      });
    }

    return findings.sort((a, b) => b.ageDays - a.ageDays);
  }

  /** Phase 12.5 — Cluster unanswered + low-confidence events into prioritized KB gaps. */
  detectGaps(events: readonly KbTrackingEvent[]): KbGapFinding[] {
    const actionable = events.filter(
      (e) =>
        e.eventType === "unanswered_query" ||
        e.eventType === "low_confidence_query",
    );

    const groups = new Map<
      string,
      {
        topicLabel: string;
        events: KbTrackingEvent[];
        sampleQueries: string[];
      }
    >();

    for (const event of actionable) {
      const keywords = extractTopicKeywords(event.query);
      const topicKey =
        keywords.length > 0
          ? keywords.slice(0, 3).join("-")
          : normalizeQuery(event.query) || "general";
      const topicLabel =
        keywords.length > 0
          ? titleCase(keywords.slice(0, 3).join(" "))
          : titleCase(normalizeQuery(event.query) || "General Support");

      const group = groups.get(topicKey) ?? {
        topicLabel,
        events: [],
        sampleQueries: [],
      };
      group.events.push(event);
      if (
        group.sampleQueries.length < 3 &&
        !group.sampleQueries.includes(event.query)
      ) {
        group.sampleQueries.push(event.query);
      }
      groups.set(topicKey, group);
    }

    const gaps: KbGapFinding[] = [];

    for (const [topicKey, group] of groups.entries()) {
      const unansweredCount = group.events.filter(
        (e) => e.eventType === "unanswered_query",
      ).length;
      const lowConfidenceCount = group.events.filter(
        (e) => e.eventType === "low_confidence_query",
      ).length;
      const avgConfidence = round4(
        group.events.reduce((sum, e) => sum + e.confidence, 0) /
          group.events.length,
      );
      const lastSeenAt = group.events
        .map((e) => e.recordedAt)
        .sort()
        .at(-1)!;

      let priority: KbGapPriority = "low";
      if (unansweredCount >= 2 || group.events.length >= 3) {
        priority = "high";
      } else if (unansweredCount >= 1 || lowConfidenceCount >= 2) {
        priority = "medium";
      }

      gaps.push({
        topicKey,
        topicLabel: group.topicLabel,
        queryCount: group.events.length,
        unansweredCount,
        lowConfidenceCount,
        avgConfidence,
        priority,
        sampleQueries: group.sampleQueries,
        lastSeenAt,
      });
    }

    const priorityRank: Record<KbGapPriority, number> = {
      high: 3,
      medium: 2,
      low: 1,
    };

    return gaps.sort(
      (a, b) =>
        priorityRank[b.priority] - priorityRank[a.priority] ||
        b.queryCount - a.queryCount,
    );
  }

  /** Phase 12.6 — Generate structured article suggestions from detected KB gaps. */
  generateArticleSuggestions(
    gaps: readonly KbGapFinding[],
  ): ArticleSuggestion[] {
    return gaps.map((gap) => {
      const isCreate = gap.unansweredCount >= gap.lowConfidenceCount;

      return {
        suggestedTitle: isCreate
          ? `Guide: ${gap.topicLabel}`
          : `Update & Clarify: ${gap.topicLabel}`,
        topicKey: gap.topicKey,
        priority: gap.priority,
        reason: isCreate
          ? `${gap.unansweredCount} unanswered query(ies) detected for "${gap.topicLabel}".`
          : `${gap.lowConfidenceCount} low-confidence query(ies) (avg confidence ${gap.avgConfidence.toFixed(2)}) detected for "${gap.topicLabel}".`,
        targetQuestions: [...gap.sampleQueries],
        outline: isCreate
          ? [
              "Overview & Eligibility",
              "Step-by-Step Instructions",
              "Common Exceptions & Edge Cases",
              "Contact & Escalation Details",
            ]
          : [
              "Clarify ambiguous wording & add direct answers",
              "Add exact examples matching customer questions",
              "Update keywords, headings, and FAQ entries",
            ],
        recommendedAction: isCreate
          ? "create_article"
          : "update_existing_article",
      };
    });
  }

  /** Generates a complete tenant-scoped Phase 12 report. */
  buildReport(
    tenantId: string,
    documents: readonly KbDocumentFreshnessInput[] = [],
    options: KbIntelligenceOptions = {},
  ): KbIntelligenceReport {
    if (!tenantId.trim()) {
      throw new Error("Tenant ID is required for KB intelligence report.");
    }

    const events = this.eventStore.listByTenant(tenantId);
    const unansweredQueries = this.aggregateQueryEvents(
      events.filter((e) => e.eventType === "unanswered_query"),
    );
    const lowConfidenceQueries = this.aggregateQueryEvents(
      events.filter((e) => e.eventType === "low_confidence_query"),
    );
    const staleDocuments = this.detectStaleDocuments(documents, options);
    const gaps = this.detectGaps(events);
    const suggestions = this.generateArticleSuggestions(gaps);

    return {
      generatedAt: (options.now ?? new Date()).toISOString(),
      tenantId,
      totalEventsAnalyzed: events.length,
      unansweredQueries,
      lowConfidenceQueries,
      staleDocuments,
      gaps,
      suggestions,
    };
  }

  private aggregateQueryEvents(
    events: readonly KbTrackingEvent[],
  ): QueryClusterSummary[] {
    const map = new Map<
      string,
      {
        sampleQuery: string;
        count: number;
        confidenceSum: number;
        firstSeenAt: string;
        lastSeenAt: string;
        eventTypes: Set<KbTrackingEvent["eventType"]>;
      }
    >();

    for (const event of events) {
      const key = normalizeQuery(event.query);
      const existing = map.get(key);

      if (!existing) {
        map.set(key, {
          sampleQuery: event.query,
          count: 1,
          confidenceSum: event.confidence,
          firstSeenAt: event.recordedAt,
          lastSeenAt: event.recordedAt,
          eventTypes: new Set([event.eventType]),
        });
        continue;
      }

      existing.count += 1;
      existing.confidenceSum += event.confidence;
      if (event.recordedAt < existing.firstSeenAt) {
        existing.firstSeenAt = event.recordedAt;
      }
      if (event.recordedAt > existing.lastSeenAt) {
        existing.lastSeenAt = event.recordedAt;
      }
      existing.eventTypes.add(event.eventType);
    }

    return [...map.entries()]
      .map(([normalizedQuery, entry]) => ({
        normalizedQuery,
        sampleQuery: entry.sampleQuery,
        count: entry.count,
        avgConfidence: round4(entry.confidenceSum / entry.count),
        firstSeenAt: entry.firstSeenAt,
        lastSeenAt: entry.lastSeenAt,
        eventTypes: [...entry.eventTypes],
      }))
      .sort((a, b) => b.count - a.count);
  }
}

export const kbIntelligenceService = new KbIntelligenceService();
