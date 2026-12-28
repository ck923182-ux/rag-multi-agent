import { performance } from "node:perf_hooks";

import {
  computeNdcgAtK,
  computePercentile,
  computePrecisionAtK,
  computeRecallAtK,
  computeReciprocalRank,
  roundMetric,
} from "./search-benchmark.metrics.js";

import type {
  BenchmarkQueryCase,
  BenchmarkReport,
  BenchmarkRunner,
  QueryEvaluationMetrics,
  StrategyBenchmarkSummary,
} from "./search-benchmark.types.js";

export interface RunBenchmarkOptions {
  topK?: number;
}

/**
 * Evaluates multiple named search strategies against a labeled query dataset,
 * computes standard IR quality & latency metrics, and selects a recommended winner.
 */
export class SearchBenchmarkService {
  async run(
    runners: readonly BenchmarkRunner[],
    dataset: readonly BenchmarkQueryCase[],
    options: RunBenchmarkOptions = {},
  ): Promise<BenchmarkReport> {
    if (runners.length === 0) {
      throw new Error("At least one benchmark runner is required.");
    }

    if (dataset.length === 0) {
      throw new Error("Benchmark dataset cannot be empty.");
    }

    const topK = options.topK ?? 5;
    if (!Number.isInteger(topK) || topK < 1 || topK > 100) {
      throw new Error("Benchmark topK must be an integer between 1 and 100.");
    }

    const summaries: StrategyBenchmarkSummary[] = [];

    for (const runner of runners) {
      summaries.push(await this.evaluateRunner(runner, dataset, topK));
    }

    summaries.sort((a, b) => {
      if (b.compositeScore !== a.compositeScore) {
        return b.compositeScore - a.compositeScore;
      }
      return a.avgLatencyMs - b.avgLatencyMs;
    });

    const winner = summaries[0];
    if (!winner) {
      throw new Error("No benchmark summaries were produced.");
    }

    return {
      topK,
      totalQueries: dataset.length,
      generatedAt: new Date().toISOString(),
      recommendedStrategy: winner.strategyName,
      strategies: summaries,
    };
  }

  formatMarkdownReport(report: BenchmarkReport): string {
    const header = [
      `# Search Benchmark Report (Top-${report.topK})`,
      "",
      `- **Queries:** ${report.totalQueries}`,
      `- **Recommended Strategy:** \`${report.recommendedStrategy}\``,
      `- **Generated:** ${report.generatedAt}`,
      "",
      "| Strategy | Recall@K | Precision@K | MRR | nDCG@K | Hit Rate | Composite | Avg ms | P95 ms |",
      "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ];

    const rows = report.strategies.map((s) =>
      [
        `| ${s.strategyName}`,
        s.avgRecallAtK.toFixed(4),
        s.avgPrecisionAtK.toFixed(4),
        s.mrr.toFixed(4),
        s.avgNdcgAtK.toFixed(4),
        s.hitRateAtK.toFixed(4),
        s.compositeScore.toFixed(4),
        s.avgLatencyMs.toFixed(2),
        `${s.p95LatencyMs.toFixed(2)} |`,
      ].join(" | "),
    );

    return [...header, ...rows].join("\n");
  }

  private async evaluateRunner(
    runner: BenchmarkRunner,
    dataset: readonly BenchmarkQueryCase[],
    topK: number,
  ): Promise<StrategyBenchmarkSummary> {
    const queryMetrics: QueryEvaluationMetrics[] = [];
    const latencies: number[] = [];

    for (const testCase of dataset) {
      const relevantSet = new Set(testCase.relevantChunkIds);

      const startedAt = performance.now();
      const retrievedIds = await runner.search(testCase.query, topK);
      const latencyMs = roundMetric(performance.now() - startedAt, 2);

      latencies.push(latencyMs);

      const recallAtK = computeRecallAtK(retrievedIds, relevantSet, topK);
      const precisionAtK = computePrecisionAtK(retrievedIds, relevantSet, topK);
      const reciprocalRank = computeReciprocalRank(retrievedIds, relevantSet, topK);
      const ndcgAtK = computeNdcgAtK(
        retrievedIds,
        relevantSet,
        topK,
        testCase.relevanceGrades,
      );
      const hitAtK = recallAtK > 0 ? 1 : 0;

      queryMetrics.push({
        queryId: testCase.id,
        query: testCase.query,
        category: testCase.category,
        retrievedIds,
        latencyMs,
        recallAtK: roundMetric(recallAtK),
        precisionAtK: roundMetric(precisionAtK),
        reciprocalRank: roundMetric(reciprocalRank),
        ndcgAtK: roundMetric(ndcgAtK),
        hitAtK,
      });
    }

    const total = queryMetrics.length;
    const avg = (selector: (m: QueryEvaluationMetrics) => number): number =>
      queryMetrics.reduce((sum, m) => sum + selector(m), 0) / total;

    const avgRecallAtK = roundMetric(avg((m) => m.recallAtK));
    const avgPrecisionAtK = roundMetric(avg((m) => m.precisionAtK));
    const mrr = roundMetric(avg((m) => m.reciprocalRank));
    const avgNdcgAtK = roundMetric(avg((m) => m.ndcgAtK));
    const hitRateAtK = roundMetric(avg((m) => m.hitAtK));

    const avgLatencyMs = roundMetric(
      latencies.reduce((sum, value) => sum + value, 0) / total,
      2,
    );
    const p50LatencyMs = roundMetric(computePercentile(latencies, 50), 2);
    const p95LatencyMs = roundMetric(computePercentile(latencies, 95), 2);
    const minLatencyMs = roundMetric(Math.min(...latencies), 2);
    const maxLatencyMs = roundMetric(Math.max(...latencies), 2);

    // Weighted composite quality score emphasizing ranking quality and recall.
    const compositeScore = roundMetric(
      0.35 * avgNdcgAtK + 0.30 * mrr + 0.25 * avgRecallAtK + 0.10 * hitRateAtK,
    );

    const byCategory: StrategyBenchmarkSummary["byCategory"] = {};
    const grouped = new Map<string, QueryEvaluationMetrics[]>();

    for (const metric of queryMetrics) {
      const existing = grouped.get(metric.category);
      if (existing) {
        existing.push(metric);
      } else {
        grouped.set(metric.category, [metric]);
      }
    }

    for (const [category, items] of grouped.entries()) {
      const count = items.length;
      byCategory[category] = {
        count,
        avgRecallAtK: roundMetric(
          items.reduce((sum, m) => sum + m.recallAtK, 0) / count,
        ),
        mrr: roundMetric(
          items.reduce((sum, m) => sum + m.reciprocalRank, 0) / count,
        ),
        avgNdcgAtK: roundMetric(
          items.reduce((sum, m) => sum + m.ndcgAtK, 0) / count,
        ),
        hitRateAtK: roundMetric(
          items.reduce((sum, m) => sum + m.hitAtK, 0) / count,
        ),
      };
    }

    return {
      strategyName: runner.name,
      totalQueries: total,
      topK,
      avgRecallAtK,
      avgPrecisionAtK,
      mrr,
      avgNdcgAtK,
      hitRateAtK,
      avgLatencyMs,
      p50LatencyMs,
      p95LatencyMs,
      minLatencyMs,
      maxLatencyMs,
      compositeScore,
      byCategory,
      queryMetrics,
    };
  }
}

export const searchBenchmarkService = new SearchBenchmarkService();
