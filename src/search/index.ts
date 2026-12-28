export { SearchService, searchService } from "./search.service.js";
export type { SearchServiceDependencies } from "./search.service.js";
export type {
  SearchServiceInput,
  SearchServiceResponse,
  SearchServiceResult,
} from "./search.types.js";

export {
  QueryClassifierService,
  queryClassifierService,
} from "./query-classifier.service.js";
export type {
  QueryClassificationResult,
  QueryClassifierProvider,
  QueryIntent,
  QuerySignals,
} from "./query-classifier.types.js";

export {
  StrategySelectorService,
  strategySelectorService,
} from "./strategy-selector.service.js";
export type {
  SelectedSearchPlan,
  StrategySelectionOptions,
} from "./strategy-selector.types.js";

export {
  SearchRetrievalService,
  searchRetrievalService,
} from "./search-retrieval.service.js";
export type { SearchRetrievalDependencies } from "./search-retrieval.service.js";
export type {
  FallbackTrigger,
  SearchRetrievalInput,
  SearchRetrievalResponse,
} from "./search-retrieval.types.js";

export {
  SearchRankingService,
  searchRankingService,
} from "./search-ranking.service.js";
export type {
  RankedSearchResult,
  RankingScoreBreakdown,
  SearchRankingOptions,
  SearchRankingResponse,
} from "./search-ranking.types.js";

export {
  SearchEvidenceService,
  searchEvidenceService,
} from "./search-evidence.service.js";
export type {
  EvidenceBuildInput,
  EvidenceBuildOptions,
  EvidenceCitation,
  EvidenceItem,
  EvidenceMetadata,
  EvidenceQuality,
  SearchEvidenceOutput,
} from "./search-evidence.types.js";
