export interface ExpandedQueryItem {
  text: string;
  reason: "original" | "normalized" | "synonym" | "keyword";
  weight: number;
}

export interface QueryExpansionOptions {
  /** Maximum number of expanded query variants to return (excluding original). Defaults to 3. */
  maxExpansions?: number;
  /** Include synonym-based query variants. Defaults to true. */
  includeSynonyms?: boolean;
  /** Include stopword-stripped keyword variant. Defaults to true. */
  includeKeywordVariant?: boolean;
}

export interface QueryExpansionResult {
  originalQuery: string;
  provider: string;
  expandedQueries: ExpandedQueryItem[];
  matchedSynonyms: Record<string, string[]>;
}

export interface QueryExpanderProvider {
  readonly name: string;
  expand(
    query: string,
    options?: QueryExpansionOptions,
  ): Promise<QueryExpansionResult>;
}
