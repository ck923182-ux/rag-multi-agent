import type {
  SearchCandidate,
  SearchSource,
} from "./search-common.types.js";

export interface RrfRankedList {
  /** Identifier for the retriever or expanded query list (e.g. "semantic", "fts", "fuzzy"). */
  sourceName: string;
  /** Relative weight applied to this list's reciprocal rank contributions. Defaults to 1.0. */
  weight?: number;
  /** Ordered results from best (index 0, rank 1) to worst. */
  items: SearchCandidate[];
}

export interface RrfOptions {
  /** RRF smoothing constant. Standard literature default is 60. */
  k?: number;
  /** Maximum number of fused results to return. If omitted, returns all unique candidates. */
  topK?: number;
}

export interface RrfContribution {
  sourceName: string;
  rank: number;
  rawScore: number;
  weight: number;
  contribution: number;
}

export interface RrfResultItem {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  source: SearchSource;
  rrfScore: number;
  matchedSources: string[];
  bestRank: number;
  contributions: RrfContribution[];
}
