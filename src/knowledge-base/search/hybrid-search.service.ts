import { performance } from "node:perf_hooks";

import { retrievalService } from "../retrieval/retrieval.service.js";
import type { RetrievalService } from "../retrieval/retrieval.service.js";

import { ftsSearchService } from "./fts-search.service.js";
import type { FtsSearchService } from "./fts-search.service.js";

import { fuzzySearchService } from "./fuzzy-search.service.js";
import type { FuzzySearchService } from "./fuzzy-search.service.js";

import { DEFAULT_RRF_K, reciprocalRankFusion } from "./rrf.js";

import type {
  SearchCandidate,
  SearchStrategyName,
  StrategyExecutionError,
  StrategyTiming,
} from "./search-common.types.js";

import { sqlSearchService } from "./sql-search.service.js";
import type { SqlSearchService } from "./sql-search.service.js";

import type {
  HybridFusionMode,
  HybridSearchInput,
  HybridSearchResponse,
  HybridSearchResult,
  HybridSearchWeights,
} from "./hybrid-search.types.js";

export const DEFAULT_HYBRID_STRATEGIES: readonly SearchStrategyName[] = [
  "semantic",
  "fts",
  "fuzzy",
];

export const DEFAULT_HYBRID_WEIGHTS: Readonly<Record<SearchStrategyName, number>> = {
  semantic: 1.0,
  fts: 0.8,
  fuzzy: 0.5,
  sql: 0.4,
};

export interface HybridSearchDependencies {
  sql?: Pick<SqlSearchService, "search">;
  fts?: Pick<FtsSearchService, "search">;
  semantic?: Pick<RetrievalService, "retrieve">;
  fuzzy?: Pick<FuzzySearchService, "search">;
}

interface StrategyRunOutput {
  strategy: SearchStrategyName;
  items: SearchCandidate[];
  timing: StrategyTiming;
  error?: StrategyExecutionError;
}

/**
 * Min-max normalize scores in [0, 1].
 * When all items share the exact same score (including single-item lists),
 * positive scores map to 1.0 and non-positive scores map to 0.0.
 */
function normalizeScores(items: readonly SearchCandidate[]): Map<string, number> {
  const normalized = new Map<string, number>();

  if (items.length === 0) {
    return normalized;
  }

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const item of items) {
    if (item.score < min) min = item.score;
    if (item.score > max) max = item.score;
  }

  const range = max - min;

  for (const item of items) {
    if (normalized.has(item.chunkId)) {
      continue;
    }

    if (range === 0) {
      normalized.set(item.chunkId, item.score > 0 ? 1 : 0);
    } else {
      normalized.set(item.chunkId, (item.score - min) / range);
    }
  }

  return normalized;
}

function getEffectiveWeights(
  overrides?: HybridSearchWeights,
): Record<SearchStrategyName, number> {
  return {
    sql: overrides?.sql ?? DEFAULT_HYBRID_WEIGHTS.sql,
    fts: overrides?.fts ?? DEFAULT_HYBRID_WEIGHTS.fts,
    semantic: overrides?.semantic ?? DEFAULT_HYBRID_WEIGHTS.semantic,
    fuzzy: overrides?.fuzzy ?? DEFAULT_HYBRID_WEIGHTS.fuzzy,
  };
}

export class HybridSearchService {
  private readonly sql: Pick<SqlSearchService, "search">;
  private readonly fts: Pick<FtsSearchService, "search">;
  private readonly semantic: Pick<RetrievalService, "retrieve">;
  private readonly fuzzy: Pick<FuzzySearchService, "search">;

  constructor(deps: HybridSearchDependencies = {}) {
    this.sql = deps.sql ?? sqlSearchService;
    this.fts = deps.fts ?? ftsSearchService;
    this.semantic = deps.semantic ?? retrievalService;
    this.fuzzy = deps.fuzzy ?? fuzzySearchService;
  }

  async search(input: HybridSearchInput): Promise<HybridSearchResponse> {
    this.validateInput(input);

    const startedAt = performance.now();
    const tenantId = input.tenantId.trim();
    const query = input.query.trim();
    const topK = input.topK ?? 5;
    const candidateTopK =
      input.candidateTopK ?? Math.min(Math.max(topK * 3, 15), 100);
    const fusionMode: HybridFusionMode = input.fusionMode ?? "rrf";
    const strategies = Array.from(
      new Set(input.strategies ?? DEFAULT_HYBRID_STRATEGIES),
    );
    const weights = getEffectiveWeights(input.weights);
    const rrfK = input.rrfK ?? DEFAULT_RRF_K;
    const fuzzyThreshold = input.fuzzyThreshold ?? 0.30;

    const runs = await Promise.all(
      strategies.map((strategy) =>
        this.runStrategy(strategy, {
          tenantId,
          query,
          candidateTopK,
          fuzzyThreshold,
        }),
      ),
    );

    const timings = runs.map((run) => run.timing);
    const errors = runs
      .map((run) => run.error)
      .filter((err): err is StrategyExecutionError => err !== undefined);
    const successfulRuns = runs.filter((run) => run.timing.succeeded);

    if (successfulRuns.length === 0) {
      const details = errors
        .map((err) => `${err.strategy}: ${err.message}`)
        .join("; ");
      throw new Error(`All hybrid search strategies failed (${details}).`);
    }

    const results =
      fusionMode === "rrf"
        ? this.fuseWithRrf(successfulRuns, weights, rrfK, topK)
        : this.fuseWithWeights(successfulRuns, weights, topK);

    return {
      query,
      fusionMode,
      strategiesRequested: strategies,
      strategiesSucceeded: successfulRuns.map((run) => run.strategy),
      totalResults: results.length,
      totalLatencyMs: Number((performance.now() - startedAt).toFixed(2)),
      timings,
      errors,
      results,
    };
  }

  private async runStrategy(
    strategy: SearchStrategyName,
    params: {
      tenantId: string;
      query: string;
      candidateTopK: number;
      fuzzyThreshold: number;
    },
  ): Promise<StrategyRunOutput> {
    const start = performance.now();

    try {
      let items: SearchCandidate[];

      switch (strategy) {
        case "sql": {
          const response = await this.sql.search({
            tenantId: params.tenantId,
            query: params.query,
            topK: params.candidateTopK,
          });
          items = response.results.map((item, idx) => ({
            chunkId: item.chunkId,
            documentId: item.documentId,
            versionId: item.versionId,
            chunkIndex: item.chunkIndex,
            content: item.content,
            tokenCount: item.tokenCount,
            // SQL ILIKE has no relevance score; use reciprocal position proxy.
            score: 1 / (idx + 1),
            source: item.source,
          }));
          break;
        }
        case "fts": {
          const response = await this.fts.search({
            tenantId: params.tenantId,
            query: params.query,
            topK: params.candidateTopK,
          });
          items = response.results.map((item) => ({
            chunkId: item.chunkId,
            documentId: item.documentId,
            versionId: item.versionId,
            chunkIndex: item.chunkIndex,
            content: item.content,
            tokenCount: item.tokenCount,
            score: item.rank,
            source: item.source,
          }));
          break;
        }
        case "semantic": {
          const response = await this.semantic.retrieve({
            tenantId: params.tenantId,
            query: params.query,
            topK: params.candidateTopK,
          });
          items = response.chunks.map((chunk) => ({
            chunkId: chunk.chunkId,
            documentId: chunk.documentId,
            versionId: chunk.versionId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            tokenCount: chunk.tokenCount,
            score: chunk.similarity,
            source: chunk.source,
          }));
          break;
        }
        case "fuzzy": {
          const response = await this.fuzzy.search({
            tenantId: params.tenantId,
            query: params.query,
            topK: params.candidateTopK,
            threshold: params.fuzzyThreshold,
          });
          items = response.results.map((item) => ({
            chunkId: item.chunkId,
            documentId: item.documentId,
            versionId: item.versionId,
            chunkIndex: item.chunkIndex,
            content: item.content,
            tokenCount: item.tokenCount,
            score: item.similarity,
            source: item.source,
          }));
          break;
        }
      }

      return {
        strategy,
        items,
        timing: {
          strategy,
          latencyMs: Number((performance.now() - start).toFixed(2)),
          resultCount: items.length,
          succeeded: true,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        strategy,
        items: [],
        timing: {
          strategy,
          latencyMs: Number((performance.now() - start).toFixed(2)),
          resultCount: 0,
          succeeded: false,
          error: message,
        },
        error: {
          strategy,
          message,
        },
      };
    }
  }

  private fuseWithRrf(
    runs: readonly StrategyRunOutput[],
    weights: Record<SearchStrategyName, number>,
    rrfK: number,
    topK: number,
  ): HybridSearchResult[] {
    const normalizedByStrategy = new Map<
      SearchStrategyName,
      Map<string, number>
    >();

    for (const run of runs) {
      normalizedByStrategy.set(run.strategy, normalizeScores(run.items));
    }

    const fused = reciprocalRankFusion(
      runs.map((run) => ({
        sourceName: run.strategy,
        weight: weights[run.strategy],
        items: run.items,
      })),
      { k: rrfK, topK },
    );

    return fused.map((item) => {
      const rawScores: Partial<Record<SearchStrategyName, number>> = {};
      const normalizedScores: Partial<Record<SearchStrategyName, number>> = {};
      const ranks: Partial<Record<SearchStrategyName, number>> = {};
      const matchedBy: SearchStrategyName[] = [];

      for (const contribution of item.contributions) {
        const strategy = contribution.sourceName as SearchStrategyName;
        matchedBy.push(strategy);
        rawScores[strategy] = contribution.rawScore;
        ranks[strategy] = contribution.rank;
        const norm = normalizedByStrategy.get(strategy)?.get(item.chunkId);
        if (norm !== undefined) {
          normalizedScores[strategy] = norm;
        }
      }

      return {
        chunkId: item.chunkId,
        documentId: item.documentId,
        versionId: item.versionId,
        chunkIndex: item.chunkIndex,
        content: item.content,
        tokenCount: item.tokenCount,
        score: item.rrfScore,
        matchedBy,
        rawScores,
        normalizedScores,
        ranks,
        source: item.source,
      };
    });
  }

  private fuseWithWeights(
    runs: readonly StrategyRunOutput[],
    weights: Record<SearchStrategyName, number>,
    topK: number,
  ): HybridSearchResult[] {
    const activeWeightSum = runs.reduce(
      (sum, run) => sum + weights[run.strategy],
      0,
    );

    if (activeWeightSum <= 0) {
      return [];
    }

    const entries = new Map<
      string,
      {
        candidate: SearchCandidate;
        weightedScore: number;
        matchedBy: SearchStrategyName[];
        rawScores: Partial<Record<SearchStrategyName, number>>;
        normalizedScores: Partial<Record<SearchStrategyName, number>>;
        ranks: Partial<Record<SearchStrategyName, number>>;
      }
    >();

    for (const run of runs) {
      const weight = weights[run.strategy];
      if (weight <= 0) {
        continue;
      }

      const normalized = normalizeScores(run.items);
      const seen = new Set<string>();

      for (let index = 0; index < run.items.length; index += 1) {
        const item = run.items[index];
        if (!item || seen.has(item.chunkId)) {
          continue;
        }
        seen.add(item.chunkId);

        const normScore = normalized.get(item.chunkId) ?? 0;
        const rank = index + 1;
        const contribution = (weight / activeWeightSum) * normScore;

        const existing = entries.get(item.chunkId);
        if (existing) {
          existing.weightedScore += contribution;
          existing.matchedBy.push(run.strategy);
          existing.rawScores[run.strategy] = item.score;
          existing.normalizedScores[run.strategy] = normScore;
          existing.ranks[run.strategy] = rank;
        } else {
          entries.set(item.chunkId, {
            candidate: item,
            weightedScore: contribution,
            matchedBy: [run.strategy],
            rawScores: { [run.strategy]: item.score },
            normalizedScores: { [run.strategy]: normScore },
            ranks: { [run.strategy]: rank },
          });
        }
      }
    }

    return Array.from(entries.values())
      .map<HybridSearchResult>((entry) => ({
        chunkId: entry.candidate.chunkId,
        documentId: entry.candidate.documentId,
        versionId: entry.candidate.versionId,
        chunkIndex: entry.candidate.chunkIndex,
        content: entry.candidate.content,
        tokenCount: entry.candidate.tokenCount,
        score: entry.weightedScore,
        matchedBy: entry.matchedBy,
        rawScores: entry.rawScores,
        normalizedScores: entry.normalizedScores,
        ranks: entry.ranks,
        source: entry.candidate.source,
      }))
      .sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        if (b.matchedBy.length !== a.matchedBy.length) {
          return b.matchedBy.length - a.matchedBy.length;
        }
        return a.chunkId.localeCompare(b.chunkId);
      })
      .slice(0, topK);
  }

  private validateInput(input: HybridSearchInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    const query = input.query.trim();
    if (!query) {
      throw new Error("Search query is required.");
    }

    if (query.length > 500) {
      throw new Error("Search query must not exceed 500 characters.");
    }

    const topK = input.topK ?? 5;
    if (!Number.isInteger(topK) || topK < 1 || topK > 100) {
      throw new Error("topK must be an integer between 1 and 100.");
    }

    if (input.candidateTopK !== undefined) {
      if (
        !Number.isInteger(input.candidateTopK) ||
        input.candidateTopK < 1 ||
        input.candidateTopK > 100
      ) {
        throw new Error("candidateTopK must be an integer between 1 and 100.");
      }
    }

    if (input.strategies !== undefined && input.strategies.length === 0) {
      throw new Error("At least one search strategy must be enabled.");
    }

    if (input.rrfK !== undefined && (!Number.isFinite(input.rrfK) || input.rrfK <= 0)) {
      throw new Error("rrfK must be a positive finite number.");
    }

    if (input.fuzzyThreshold !== undefined) {
      if (
        !Number.isFinite(input.fuzzyThreshold) ||
        input.fuzzyThreshold < 0 ||
        input.fuzzyThreshold > 1
      ) {
        throw new Error("fuzzyThreshold must be a number between 0 and 1.");
      }
    }

    if (input.weights) {
      for (const [key, value] of Object.entries(input.weights)) {
        if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
          throw new Error(
            `Weight for "${key}" must be a non-negative finite number.`,
          );
        }
      }
    }
  }
}

export const hybridSearchService = new HybridSearchService();
