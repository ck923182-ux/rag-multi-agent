import type { SearchCandidate } from "./search-common.types.js";

export interface RerankOptions {
  topK?: number;
  minScore?: number;
}

export interface RerankScoreBreakdown {
  baseScoreNormalized: number;
  termCoverage: number;
  exactPhraseMatch: number;
  titleMatch: number;
  termProximity: number;
}

export interface RerankedCandidate extends SearchCandidate {
  originalRank: number;
  newRank: number;
  baseScore: number;
  rerankScore: number;
  breakdown: RerankScoreBreakdown;
}

export interface RerankResult {
  query: string;
  provider: string;
  totalCandidates: number;
  totalResults: number;
  latencyMs: number;
  results: RerankedCandidate[];
}

export interface RerankerProvider {
  readonly name: string;
  rerank(
    query: string,
    candidates: readonly SearchCandidate[],
    options?: RerankOptions,
  ): Promise<RerankedCandidate[]>;
}
