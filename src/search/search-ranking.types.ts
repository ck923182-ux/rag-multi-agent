import type {
  SearchSource,
  SearchStrategyName,
} from "../knowledge-base/search/index.js";

export interface SearchRankingOptions {
  /** Final number of ranked results to return. Defaults to 5. */
  topK?: number;
  /** Minimum final score required to remain in output (0–1). */
  minScore?: number;
  /** Max chunks allowed from the same document before deferring to other docs. Defaults to 2. */
  maxChunksPerDocument?: number;
  /** Weight applied to multi-retriever consensus boost (0–0.5). Defaults to 0.15. */
  consensusWeight?: number;
}

export interface RankingScoreBreakdown {
  retrievalScore: number;
  normalizedBaseScore: number;
  consensusBonus: number;
  finalScore: number;
}

export interface RankedSearchResult {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  retrievalRank: number;
  finalRank: number;
  rankDelta: number;
  score: number;
  confidence: number;
  matchedBy: SearchStrategyName[];
  matchedQueries: string[];
  breakdown: RankingScoreBreakdown;
  source: SearchSource;
}

export interface SearchRankingResponse {
  query: string;
  totalInputCandidates: number;
  duplicatesRemoved: number;
  filteredByMinScore: number;
  deferredByDiversity: number;
  totalResults: number;
  results: RankedSearchResult[];
}
