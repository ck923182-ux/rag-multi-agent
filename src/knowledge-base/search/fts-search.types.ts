
export interface FtsSearchInput {
  tenantId: string;
  query: string;
  topK?: number;
}

export interface FtsSearchResult {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  rank: number;
  source: {
    documentTitle: string;
    sourceType: string;
    sourceUrl: string | null;
  };
}

export interface FtsSearchResponse {
  query: string;
  totalResults: number;
  results: FtsSearchResult[];
}
