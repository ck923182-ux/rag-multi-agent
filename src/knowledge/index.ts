export type {
  ArticleSuggestion,
  KbDocumentFreshnessInput,
  KbGapFinding,
  KbGapPriority,
  KbIntelligenceOptions,
  KbIntelligenceReport,
  QueryClusterSummary,
  StaleDocumentFinding,
  StaleSeverity,
} from "./kb-intelligence.types.js";

export {
  KbEventStoreService,
  kbEventStore,
} from "./kb-event-store.service.js";
export type { KbEventQueryOptions } from "./kb-event-store.service.js";

export {
  KbIntelligenceService,
  kbIntelligenceService,
} from "./kb-intelligence.service.js";
