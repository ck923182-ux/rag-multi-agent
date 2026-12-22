
export interface FuzzySearchInput {
  tenantId: string;
  query: string;
  topK?: number;
  threshold?: number;
}

export interface FuzzySearchResult {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  similarity: number;
  source: {
    documentTitle: string;
    sourceType: string;
    sourceUrl: string | null;
  };
}

export interface FuzzySearchResponse {
  query: string;
  totalResults: number;
  results: FuzzySearchResult[];
}
