export type SearchStrategyName =
  | "sql"
  | "fts"
  | "semantic"
  | "fuzzy";

export interface SearchSource {
  documentTitle: string;
  sourceType: string;
  sourceUrl: string | null;
}

export interface SearchCandidate {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  score: number;
  source: SearchSource;
}

export interface StrategyExecutionError {
  strategy: SearchStrategyName;
  message: string;
}

export interface StrategyTiming {
  strategy: SearchStrategyName;
  latencyMs: number;
  resultCount: number;
  succeeded: boolean;
  error?: string;
}
