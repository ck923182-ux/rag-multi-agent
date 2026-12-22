
export interface SqlSearchInput {
  tenantId: string;
  query: string;
  topK?: number;
}

export interface SqlSearchResult {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  source: {
    documentTitle: string;
    sourceType: string;
    sourceUrl: string | null;
  };
}

export interface SqlSearchResponse {
  query: string;
  totalResults: number;
  results: SqlSearchResult[];
}
