import type { KbTrackingEvent } from "../agents/index.js";

import { KbEventStoreService } from "./kb-event-store.service.js";
import { KbIntelligenceService } from "./kb-intelligence.service.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeEvent(
  overrides: Partial<KbTrackingEvent> & {
    eventId: string;
    tenantId: string;
    query: string;
    eventType: KbTrackingEvent["eventType"];
  },
): KbTrackingEvent {
  return {
    severity:
      overrides.eventType === "unanswered_query" ? "action_required" : "warning",
    confidence: overrides.eventType === "unanswered_query" ? 0 : 0.3,
    hasEvidence: overrides.eventType !== "unanswered_query",
    isLowConfidence: true,
    usedFallback: false,
    uniqueDocumentCount: overrides.eventType === "unanswered_query" ? 0 : 1,
    topChunkIds: [],
    reasons: [],
    recordedAt: "2026-12-28T10:00:00Z",
    ...overrides,
  };
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 12 KB Intelligence Unit Tests (12.1–12.6) ===");

  const store = new KbEventStoreService();
  const service = new KbIntelligenceService(store);

  // 12.1 Record KB events (tenant-isolated)
  await store.record(
    makeEvent({
      eventId: "e1",
      tenantId: "tenant-1",
      query: "International shipping policy?",
      eventType: "unanswered_query",
      recordedAt: "2026-12-25T10:00:00Z",
    }),
  );
  await store.record(
    makeEvent({
      eventId: "e2",
      tenantId: "tenant-1",
      query: "international shipping policy",
      eventType: "unanswered_query",
      recordedAt: "2026-12-27T10:00:00Z",
    }),
  );
  await store.record(
    makeEvent({
      eventId: "e3",
      tenantId: "tenant-1",
      query: "Laptop warranty claim process",
      eventType: "low_confidence_query",
      confidence: 0.35,
      recordedAt: "2026-12-28T10:00:00Z",
    }),
  );
  await store.record(
    makeEvent({
      eventId: "e4",
      tenantId: "tenant-2",
      query: "Other tenant secret question",
      eventType: "unanswered_query",
    }),
  );

  const report = service.buildReport(
    "tenant-1",
    [
      {
        documentId: "d-fresh",
        title: "Fresh FAQ",
        sourceType: "markdown",
        updatedAt: "2026-12-20T00:00:00Z",
      },
      {
        documentId: "d-warn",
        title: "Shipping Rates 2026",
        sourceType: "markdown",
        updatedAt: "2026-09-01T00:00:00Z",
      },
      {
        documentId: "d-crit",
        title: "Legacy Return Rules",
        sourceType: "wordpress",
        updatedAt: "2026-05-01T00:00:00Z",
      },
    ],
    {
      staleAfterDays: 90,
      criticalStaleAfterDays: 180,
      now: new Date("2026-12-29T00:00:00Z"),
    },
  );

  // 12.1 + tenant isolation
  assert(
    report.totalEventsAnalyzed === 3,
    `Expected 3 tenant-1 events, got ${report.totalEventsAnalyzed}.`,
  );

  // 12.2 Unanswered queries
  assert(
    report.unansweredQueries.length === 1 &&
      report.unansweredQueries[0]?.count === 2,
    "Expected international shipping clustered with count=2.",
  );

  // 12.3 Low-confidence queries
  assert(
    report.lowConfidenceQueries.length === 1 &&
      report.lowConfidenceQueries[0]?.avgConfidence === 0.35,
    "Expected 1 low-confidence query cluster.",
  );

  // 12.4 Stale content detection
  assert(
    report.staleDocuments.length === 2,
    `Expected 2 stale documents, got ${report.staleDocuments.length}.`,
  );
  assert(
    report.staleDocuments[0]?.documentId === "d-crit" &&
      report.staleDocuments[0]?.severity === "critical",
    "Expected Legacy Return Rules flagged critical first.",
  );
  assert(
    report.staleDocuments[1]?.documentId === "d-warn" &&
      report.staleDocuments[1]?.severity === "warning",
    "Expected Shipping Rates 2026 flagged warning.",
  );

  // 12.5 KB gap detection
  assert(
    report.gaps[0]?.priority === "high" &&
      report.gaps[0]?.unansweredCount === 2,
    "Expected high-priority gap for repeated unanswered query.",
  );

  // 12.6 Article suggestions
  assert(report.suggestions.length === 2, "Expected 2 article suggestions.");
  assert(
    report.suggestions[0]?.recommendedAction === "create_article" &&
      report.suggestions[0]?.priority === "high",
    "Expected create_article suggestion for unanswered gap.",
  );
  assert(
    report.suggestions[1]?.recommendedAction === "update_existing_article",
    "Expected update_existing_article suggestion for low-confidence gap.",
  );

  console.log("PASS: 12.1 KB events & tenant isolation");
  console.log("PASS: 12.2 Unanswered queries clustering");
  console.log("PASS: 12.3 Low-confidence queries clustering");
  console.log("PASS: 12.4 Stale content detection");
  console.log("PASS: 12.5 KB gap prioritization");
  console.log("PASS: 12.6 Article suggestions generation");
  console.log("\nALL PHASE 12 KB INTELLIGENCE TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
