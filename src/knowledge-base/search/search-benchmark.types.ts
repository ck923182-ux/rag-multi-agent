export type BenchmarkQueryCategory =
  | "exact"
  | "keyword"
  | "stemming"
  | "typo"
  | "semantic"
  | "multi_intent";

export interface BenchmarkQueryCase {
  id: string;
  query: string;
  category: BenchmarkQueryCategory;
  /** Relevant chunk IDs with optional graded relevance (default grade = 1). */
  relevantChunkIds: string[];
  relevanceGrades?: Record<string, number>;
}

export interface BenchmarkRunner {
  readonly name: string;
  search(query: string, topK: number): Promise<string[]>;
}

export interface QueryEvaluationMetrics {
  queryId: string;
  query: string;
  category: BenchmarkQueryCategory;
  retrievedIds: string[];
  latencyMs: number;
  recallAtK: number;
  precisionAtK: number;
  reciprocalRank: number;
  ndcgAtK: number;
  hitAtK: number;
}

export interface StrategyBenchmarkSummary {
  strategyName: string;
  totalQueries: number;
  topK: number;
  avgRecallAtK: number;
  avgPrecisionAtK: number;
  mrr: number;
  avgNdcgAtK: number;
  hitRateAtK: number;
  avgLatencyMs: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  minLatencyMs: number;
  maxLatencyMs: number;
  /** Weighted composite quality score for ranking strategies. */
  compositeScore: number;
  byCategory: Record<
    string,
    {
      count: number;
      avgRecallAtK: number;
      mrr: number;
      avgNdcgAtK: number;
      hitRateAtK: number;
    }
  >;
  queryMetrics: QueryEvaluationMetrics[];
}

export interface BenchmarkReport {
  topK: number;
  totalQueries: number;
  generatedAt: string;
  recommendedStrategy: string;
  strategies: StrategyBenchmarkSummary[];
}
