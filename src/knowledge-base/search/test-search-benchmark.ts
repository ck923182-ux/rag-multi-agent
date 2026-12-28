import {
  computeNdcgAtK,
  computePrecisionAtK,
  computeRecallAtK,
  computeReciprocalRank,
} from "./search-benchmark.metrics.js";
import { SearchBenchmarkService } from "./search-benchmark.service.js";
import type {
  BenchmarkQueryCase,
  BenchmarkRunner,
} from "./search-benchmark.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function testIrMetricsExactValues(): void {
  console.log("\nTest: IR metrics exact calculations");

  const relevant = new Set(["a", "c"]);
  const retrieved = ["x", "a", "y", "c"];

  const recall = computeRecallAtK(retrieved, relevant, 4);
  const precision = computePrecisionAtK(retrieved, relevant, 4);
  const rr = computeReciprocalRank(retrieved, relevant, 4);
  const ndcg = computeNdcgAtK(["a", "c"], relevant, 2);

  assert(recall === 1, `Expected recall=1, got ${recall}`);
  assert(precision === 0.5, `Expected precision=0.5, got ${precision}`);
  assert(rr === 0.5, `Expected RR=0.5, got ${rr}`);
  assert(Math.abs(ndcg - 1) < 1e-12, `Expected perfect nDCG=1, got ${ndcg}`);

  const partialNdcg = computeNdcgAtK(
    ["b", "a"],
    new Set(["a", "b"]),
    2,
    { a: 3, b: 1 },
  );
  assert(
    partialNdcg < 1 && partialNdcg > 0,
    "Sub-optimal graded ordering must yield 0 < nDCG < 1.",
  );

  console.log("PASS: IR metrics exact calculations");
}

async function testBenchmarkSelectsWinnerAndFormatsReport(): Promise<void> {
  console.log("\nTest: Search benchmark ranks strategies and formats Markdown");

  const dataset: BenchmarkQueryCase[] = [
    {
      id: "q1",
      query: "refund policy",
      category: "exact",
      relevantChunkIds: ["c-refund"],
    },
    {
      id: "q2",
      query: "refnd polcy",
      category: "typo",
      relevantChunkIds: ["c-refund"],
    },
    {
      id: "q3",
      query: "get my money back",
      category: "semantic",
      relevantChunkIds: ["c-refund"],
    },
  ];

  const sqlRunner: BenchmarkRunner = {
    name: "sql",
    async search(query) {
      return query === "refund policy" ? ["c-refund"] : ["c-other"];
    },
  };

  const productionRunner: BenchmarkRunner = {
    name: "production_hybrid_rrf",
    async search() {
      return ["c-refund", "c-other"];
    },
  };

  const service = new SearchBenchmarkService();
  const report = await service.run([sqlRunner, productionRunner], dataset, {
    topK: 3,
  });

  assert(
    report.recommendedStrategy === "production_hybrid_rrf",
    "Expected production_hybrid_rrf to win benchmark.",
  );
  assert(
    report.strategies[0]!.hitRateAtK === 1,
    "Expected winner hitRateAtK=1.",
  );
  assert(
    report.strategies[0]!.byCategory["typo"]?.avgRecallAtK === 1,
    "Expected category breakdown for typo queries.",
  );

  const markdown = service.formatMarkdownReport(report);
  assert(
    markdown.includes("# Search Benchmark Report (Top-3)"),
    "Expected Markdown report heading.",
  );
  assert(
    markdown.includes("production_hybrid_rrf"),
    "Expected winning strategy in Markdown report.",
  );

  console.log("PASS: Search benchmark ranks strategies and formats Markdown");
}

async function runBenchmarkTests(): Promise<void> {
  console.log("\n=== Search Benchmark Unit Tests ===");
  testIrMetricsExactValues();
  await testBenchmarkSelectsWinnerAndFormatsReport();
  console.log("\nALL SEARCH BENCHMARK TESTS PASSED");
}

await runBenchmarkTests();
