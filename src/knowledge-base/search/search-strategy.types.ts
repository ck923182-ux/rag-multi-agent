import type {
  SearchSource,
  SearchStrategyName,
  StrategyExecutionError,
  StrategyTiming,
} from "./search-common.types.js";
import type { RerankScoreBreakdown } from "./reranker.types.js";

export type ProductionSearchProfile =
  | "exact"
  | "keyword"
  | "fuzzy"
  | "semantic"
  | "hybrid_weighted"
  | "hybrid_rrf"
  | "production_default";

export interface ProductionSearchInput {
  tenantId: string;
  query: string;
  topK?: number;
  profile?: ProductionSearchProfile;
  /** Override query expansion behavior for this call. */
  enableQueryExpansion?: boolean;
  /** Override reranking behavior for this call. */
  enableReranking?: boolean;
  /** Maximum number of query expansions when expansion is enabled. */
  maxExpansions?: number;
  /** Minimum similarity threshold for fuzzy search. */
  fuzzyThreshold?: number;
}

export interface ProductionSearchResult {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  score: number;
  baseScore: number;
  originalRank: number;
  finalRank: number;
  matchedBy: SearchStrategyName[];
  matchedQueries: string[];
  rerankBreakdown?: RerankScoreBreakdown;
  source: SearchSource;
}

export interface ProductionSearchResponse {
  query: string;
  profile: ProductionSearchProfile;
  expandedQueries: string[];
  strategiesRequested: SearchStrategyName[];
  strategiesSucceeded: SearchStrategyName[];
  usedFallback: boolean;
  reranked: boolean;
  rerankerProvider: string | null;
  totalResults: number;
  totalLatencyMs: number;
  timings: StrategyTiming[];
  errors: StrategyExecutionError[];
  results: ProductionSearchResult[];
}
