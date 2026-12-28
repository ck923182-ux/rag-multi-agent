import { performance } from "node:perf_hooks";

import {
  DEFAULT_HYBRID_WEIGHTS,
  HybridSearchService,
  hybridSearchService,
} from "./hybrid-search.service.js";
import {
  queryExpansionService,
} from "./query-expansion.service.js";
import type { QueryExpansionService } from "./query-expansion.service.js";
import {
  rerankerService,
} from "./reranker.service.js";
import type { RerankerService } from "./reranker.service.js";
import { DEFAULT_RRF_K, reciprocalRankFusion } from "./rrf.js";

import type {
  SearchCandidate,
  SearchStrategyName,
  StrategyExecutionError,
  StrategyTiming,
} from "./search-common.types.js";
import type { HybridFusionMode } from "./hybrid-search.types.js";
import type {
  ProductionSearchInput,
  ProductionSearchProfile,
  ProductionSearchResponse,
  ProductionSearchResult,
} from "./search-strategy.types.js";

interface ProfileConfig {
  strategies: SearchStrategyName[];
  fusionMode: HybridFusionMode;
  enableQueryExpansion: boolean;
  enableReranking: boolean;
  weights: Partial<Record<SearchStrategyName, number>>;
}

export const SEARCH_PROFILES: Readonly<Record<ProductionSearchProfile, ProfileConfig>> = {
  exact: {
    strategies: ["sql"],
    fusionMode: "weighted",
    enableQueryExpansion: false,
    enableReranking: false,
    weights: { sql: 1.0 },
  },
  keyword: {
    strategies: ["fts"],
    fusionMode: "weighted",
    enableQueryExpansion: false,
    enableReranking: false,
    weights: { fts: 1.0 },
  },
  fuzzy: {
    strategies: ["fuzzy"],
    fusionMode: "weighted",
    enableQueryExpansion: false,
    enableReranking: false,
    weights: { fuzzy: 1.0 },
  },
  semantic: {
    strategies: ["semantic"],
    fusionMode: "weighted",
    enableQueryExpansion: false,
    enableReranking: false,
    weights: { semantic: 1.0 },
  },
  hybrid_weighted: {
    strategies: ["semantic", "fts", "fuzzy"],
    fusionMode: "weighted",
    enableQueryExpansion: false,
    enableReranking: false,
    weights: DEFAULT_HYBRID_WEIGHTS,
  },
  hybrid_rrf: {
    strategies: ["semantic", "fts", "fuzzy"],
    fusionMode: "rrf",
    enableQueryExpansion: false,
    enableReranking: false,
    weights: DEFAULT_HYBRID_WEIGHTS,
  },
  production_default: {
    strategies: ["semantic", "fts", "fuzzy"],
    fusionMode: "rrf",
    enableQueryExpansion: true,
    enableReranking: true,
    weights: {
      semantic: 1.0,
      fts: 0.8,
      fuzzy: 0.5,
    },
  },
};

export interface ProductionSearchDependencies {
  hybrid?: Pick<HybridSearchService, "search">;
  expander?: Pick<QueryExpansionService, "expand">;
  reranker?: Pick<RerankerService, "rerank">;
}

/**
 * Production search pipeline selected in Phase 4.10:
 *   1. Tenant-scoped input validation
 *   2. Bounded query expansion (original query weighted 1.0)
 *   3. Parallel multi-strategy retrieval (semantic + FTS + fuzzy) with graceful fallback
 *   4. Reciprocal Rank Fusion (k = 60) across retrievers and query variants
 *   5. Local reranking (base score + term coverage + exact phrase + title + proximity)
 */
export class ProductionSearchService {
  private readonly hybrid: Pick<HybridSearchService, "search">;
  private readonly expander: Pick<QueryExpansionService, "expand">;
  private readonly reranker: Pick<RerankerService, "rerank">;

  constructor(deps: ProductionSearchDependencies = {}) {
    this.hybrid = deps.hybrid ?? hybridSearchService;
    this.expander = deps.expander ?? queryExpansionService;
    this.reranker = deps.reranker ?? rerankerService;
  }

  async search(
    input: ProductionSearchInput,
  ): Promise<ProductionSearchResponse> {
    this.validateInput(input);

    const startedAt = performance.now();
    const tenantId = input.tenantId.trim();
    const query = input.query.trim();
    const topK = input.topK ?? 5;
    const profile: ProductionSearchProfile =
      input.profile ?? "production_default";
    const profileConfig = SEARCH_PROFILES[profile];

    const enableQueryExpansion =
      input.enableQueryExpansion ?? profileConfig.enableQueryExpansion;
    const enableReranking =
      input.enableReranking ?? profileConfig.enableReranking;
    const candidateTopK = Math.min(Math.max(topK * 3, 15), 100);
    const fuzzyThreshold = input.fuzzyThreshold ?? 0.30;

    // 1. Query expansion
    const queryItems = enableQueryExpansion
      ? (
          await this.expander.expand(query, {
            maxExpansions: input.maxExpansions ?? 2,
          })
        ).expandedQueries
      : [{ text: query, reason: "original" as const, weight: 1.0 }];

    // 2. Run hybrid retrieval for each query variant
    const allTimings: StrategyTiming[] = [];
    const allErrors: StrategyExecutionError[] = [];
    const succeededStrategies = new Set<SearchStrategyName>();
    const matchedByChunk = new Map<string, Set<SearchStrategyName>>();
    const matchedQueriesByChunk = new Map<string, Set<string>>();

    const queryResponses = await Promise.all(
      queryItems.map(async (qItem) => {
        const response = await this.hybrid.search({
          tenantId,
          query: qItem.text,
          topK: candidateTopK,
          candidateTopK,
          strategies: profileConfig.strategies,
          fusionMode: profileConfig.fusionMode,
          weights: profileConfig.weights,
          rrfK: DEFAULT_RRF_K,
          fuzzyThreshold,
        });
        return { qItem, response };
      }),
    );

    for (const { qItem, response } of queryResponses) {
      allTimings.push(...response.timings);
      allErrors.push(...response.errors);

      for (const strategy of response.strategiesSucceeded) {
        succeededStrategies.add(strategy);
      }

      for (const item of response.results) {
        let strategiesSet = matchedByChunk.get(item.chunkId);
        if (!strategiesSet) {
          strategiesSet = new Set<SearchStrategyName>();
          matchedByChunk.set(item.chunkId, strategiesSet);
        }
        for (const strategy of item.matchedBy) {
          strategiesSet.add(strategy);
        }

        let queriesSet = matchedQueriesByChunk.get(item.chunkId);
        if (!queriesSet) {
          queriesSet = new Set<string>();
          matchedQueriesByChunk.set(item.chunkId, queriesSet);
        }
        queriesSet.add(qItem.text);
      }
    }

    // 3. Fuse results across expanded query variants (single query skips extra fusion)
    let candidates: SearchCandidate[];

    if (queryResponses.length === 1) {
      candidates = queryResponses[0]!.response.results.map((item) => ({
        chunkId: item.chunkId,
        documentId: item.documentId,
        versionId: item.versionId,
        chunkIndex: item.chunkIndex,
        content: item.content,
        tokenCount: item.tokenCount,
        score: item.score,
        source: item.source,
      }));
    } else {
      const fused = reciprocalRankFusion(
        queryResponses.map(({ qItem, response }) => ({
          sourceName: `query:${qItem.text}`,
          weight: qItem.weight,
          items: response.results.map((item) => ({
            chunkId: item.chunkId,
            documentId: item.documentId,
            versionId: item.versionId,
            chunkIndex: item.chunkIndex,
            content: item.content,
            tokenCount: item.tokenCount,
            score: item.score,
            source: item.source,
          })),
        })),
        { k: DEFAULT_RRF_K, topK: candidateTopK },
      );

      candidates = fused.map((item) => ({
        chunkId: item.chunkId,
        documentId: item.documentId,
        versionId: item.versionId,
        chunkIndex: item.chunkIndex,
        content: item.content,
        tokenCount: item.tokenCount,
        score: item.rrfScore,
        source: item.source,
      }));
    }

    // 4. Optional reranking
    let results: ProductionSearchResult[];
    let rerankerProvider: string | null = null;

    if (enableReranking && candidates.length > 0) {
      const reranked = await this.reranker.rerank(query, candidates, { topK });
      rerankerProvider = reranked.provider;
      results = reranked.results.map((item) => ({
        chunkId: item.chunkId,
        documentId: item.documentId,
        versionId: item.versionId,
        chunkIndex: item.chunkIndex,
        content: item.content,
        tokenCount: item.tokenCount,
        score: item.rerankScore,
        baseScore: item.baseScore,
        originalRank: item.originalRank,
        finalRank: item.newRank,
        matchedBy: Array.from(matchedByChunk.get(item.chunkId) ?? []),
        matchedQueries: Array.from(matchedQueriesByChunk.get(item.chunkId) ?? []),
        rerankBreakdown: item.breakdown,
        source: item.source,
      }));
    } else {
      results = candidates.slice(0, topK).map((item, idx) => ({
        chunkId: item.chunkId,
        documentId: item.documentId,
        versionId: item.versionId,
        chunkIndex: item.chunkIndex,
        content: item.content,
        tokenCount: item.tokenCount,
        score: item.score,
        baseScore: item.score,
        originalRank: idx + 1,
        finalRank: idx + 1,
        matchedBy: Array.from(matchedByChunk.get(item.chunkId) ?? []),
        matchedQueries: Array.from(matchedQueriesByChunk.get(item.chunkId) ?? []),
        source: item.source,
      }));
    }

    return {
      query,
      profile,
      expandedQueries: queryItems.map((q) => q.text),
      strategiesRequested: [...profileConfig.strategies],
      strategiesSucceeded: Array.from(succeededStrategies),
      usedFallback: allErrors.length > 0,
      reranked: enableReranking && rerankerProvider !== null,
      rerankerProvider,
      totalResults: results.length,
      totalLatencyMs: Number((performance.now() - startedAt).toFixed(2)),
      timings: allTimings,
      errors: allErrors,
      results,
    };
  }

  private validateInput(input: ProductionSearchInput): void {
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
  }
}

export const productionSearchService = new ProductionSearchService();
