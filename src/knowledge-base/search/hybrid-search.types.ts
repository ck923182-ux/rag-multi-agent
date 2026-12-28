import type {
  SearchSource,
  SearchStrategyName,
  StrategyExecutionError,
  StrategyTiming,
} from "./search-common.types.js";

export type HybridFusionMode = "weighted" | "rrf";

export interface HybridSearchWeights {
  sql?: number;
  fts?: number;
  semantic?: number;
  fuzzy?: number;
}

export interface HybridSearchInput {
  tenantId: string;
  query: string;
  topK?: number;
  /** How many candidates each individual retriever fetches before fusion. Defaults to max(topK * 3, 15), capped at 100. */
  candidateTopK?: number;
  /** Active retrievers to run in parallel. Defaults to ["semantic", "fts", "fuzzy"]. */
  strategies?: SearchStrategyName[];
  /** Fusion strategy. Defaults to "rrf". */
  fusionMode?: HybridFusionMode;
  /** Per-strategy weights. */
  weights?: HybridSearchWeights;
  /** RRF smoothing constant when fusionMode === "rrf". Defaults to 60. */
  rrfK?: number;
  /** Trigram similarity threshold when fuzzy search is enabled. Defaults to 0.30. */
  fuzzyThreshold?: number;
}

export interface HybridSearchResult {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  score: number;
  matchedBy: SearchStrategyName[];
  rawScores: Partial<Record<SearchStrategyName, number>>;
  normalizedScores: Partial<Record<SearchStrategyName, number>>;
  ranks: Partial<Record<SearchStrategyName, number>>;
  source: SearchSource;
}

export interface HybridSearchResponse {
  query: string;
  fusionMode: HybridFusionMode;
  strategiesRequested: SearchStrategyName[];
  strategiesSucceeded: SearchStrategyName[];
  totalResults: number;
  totalLatencyMs: number;
  timings: StrategyTiming[];
  errors: StrategyExecutionError[];
  results: HybridSearchResult[];
}
