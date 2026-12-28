import type {
  ProductionSearchProfile,
  RerankScoreBreakdown,
  SearchSource,
  SearchStrategyName,
  StrategyExecutionError,
  StrategyTiming,
} from "../knowledge-base/search/index.js";

export interface SearchServiceInput {
  tenantId: string;
  query: string;
  topK?: number;
  profile?: ProductionSearchProfile;
  minScore?: number;
  enableQueryExpansion?: boolean;
  enableReranking?: boolean;
  maxExpansions?: number;
  fuzzyThreshold?: number;
  /** Optional caller context for tracing and future search_runs persistence. */
  agentId?: string;
  agentRunId?: string;
}

export interface SearchServiceResult {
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

export interface SearchServiceResponse {
  requestId: string;
  tenantId: string;
  query: string;
  normalizedQuery: string;
  profile: ProductionSearchProfile;
  expandedQueries: string[];
  strategiesRequested: SearchStrategyName[];
  strategiesSucceeded: SearchStrategyName[];
  usedFallback: boolean;
  reranked: boolean;
  rerankerProvider: string | null;
  totalResults: number;
  latencyMs: number;
  timings: StrategyTiming[];
  errors: StrategyExecutionError[];
  agentId?: string;
  agentRunId?: string;
  results: SearchServiceResult[];
}
