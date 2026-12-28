export type QueryIntent =
  | "exact_lookup"
  | "keyword"
  | "typo_suspected"
  | "semantic_question"
  | "multi_intent";

export interface QuerySignals {
  tokenCount: number;
  charLength: number;
  hasQuotes: boolean;
  hasQuestionMark: boolean;
  startsWithQuestionWord: boolean;
  hasIdentifierPattern: boolean;
  hasMultipleClauses: boolean;
  questionCount: number;
  suspectedTypoTerms: string[];
  matchedDomainTerms: string[];
}

export interface QueryClassificationResult {
  query: string;
  normalizedQuery: string;
  primaryIntent: QueryIntent;
  secondaryIntents: QueryIntent[];
  confidence: number;
  reasons: string[];
  signals: QuerySignals;
  classifier: string;
}

export interface QueryClassifierProvider {
  readonly name: string;
  classify(query: string): Promise<QueryClassificationResult>;
}
