import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import {
  productionSearchService,
} from "../knowledge-base/search/index.js";

import type {
  ProductionSearchInput,
  ProductionSearchProfile,
  ProductionSearchService,
} from "../knowledge-base/search/index.js";

import type {
  SearchServiceInput,
  SearchServiceResponse,
  SearchServiceResult,
} from "./search.types.js";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 100;
const MAX_QUERY_LENGTH = 500;
const DEFAULT_PROFILE: ProductionSearchProfile = "production_default";

function normalizeQuery(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export interface SearchServiceDependencies {
  searchEngine?: Pick<ProductionSearchService, "search">;
}

/**
 * Phase 5.1 — Unified Search Service
 *
 * Application-level entry point for knowledge-base search.
 * Wraps the Phase 4 ProductionSearchService with consistent validation,
 * query normalization, optional minimum-score filtering, request correlation IDs,
 * and structured metadata for downstream Search Agent stages (5.2–5.6).
 */
export class SearchService {
  private readonly searchEngine: Pick<ProductionSearchService, "search">;

  constructor(deps: SearchServiceDependencies = {}) {
    this.searchEngine = deps.searchEngine ?? productionSearchService;
  }

  async search(input: SearchServiceInput): Promise<SearchServiceResponse> {
    this.validateInput(input);

    const requestId = randomUUID();
    const startedAt = performance.now();

    const tenantId = input.tenantId.trim();
    const query = input.query.trim();
    const normalizedQuery = normalizeQuery(input.query);
    const topK = input.topK ?? DEFAULT_TOP_K;
    const profile = input.profile ?? DEFAULT_PROFILE;

    const engineInput: ProductionSearchInput = {
      tenantId,
      query: normalizedQuery,
      topK,
      profile,
    };

    if (input.enableQueryExpansion !== undefined) {
      engineInput.enableQueryExpansion = input.enableQueryExpansion;
    }

    if (input.enableReranking !== undefined) {
      engineInput.enableReranking = input.enableReranking;
    }

    if (input.maxExpansions !== undefined) {
      engineInput.maxExpansions = input.maxExpansions;
    }

    if (input.fuzzyThreshold !== undefined) {
      engineInput.fuzzyThreshold = input.fuzzyThreshold;
    }

    const engineResponse = await this.searchEngine.search(engineInput);

    const filtered: SearchServiceResult[] =
      input.minScore !== undefined
        ? engineResponse.results
            .filter((item) => item.score >= input.minScore!)
            .map((item, index) => ({
              ...item,
              finalRank: index + 1,
            }))
        : engineResponse.results.map((item) => ({ ...item }));

    const response: SearchServiceResponse = {
      requestId,
      tenantId,
      query,
      normalizedQuery,
      profile: engineResponse.profile,
      expandedQueries: engineResponse.expandedQueries,
      strategiesRequested: engineResponse.strategiesRequested,
      strategiesSucceeded: engineResponse.strategiesSucceeded,
      usedFallback: engineResponse.usedFallback,
      reranked: engineResponse.reranked,
      rerankerProvider: engineResponse.rerankerProvider,
      totalResults: filtered.length,
      latencyMs: Number((performance.now() - startedAt).toFixed(2)),
      timings: engineResponse.timings,
      errors: engineResponse.errors,
      results: filtered,
    };

    if (input.agentId !== undefined && input.agentId.trim()) {
      response.agentId = input.agentId.trim();
    }

    if (input.agentRunId !== undefined && input.agentRunId.trim()) {
      response.agentRunId = input.agentRunId.trim();
    }

    return response;
  }

  private validateInput(input: SearchServiceInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    const normalized = normalizeQuery(input.query);

    if (!normalized) {
      throw new Error("Search query is required.");
    }

    if (normalized.length > MAX_QUERY_LENGTH) {
      throw new Error(
        `Search query must not exceed ${MAX_QUERY_LENGTH} characters.`,
      );
    }

    const topK = input.topK ?? DEFAULT_TOP_K;

    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new Error(
        `topK must be an integer between 1 and ${MAX_TOP_K}.`,
      );
    }

    if (input.minScore !== undefined && !Number.isFinite(input.minScore)) {
      throw new Error("minScore must be a finite number.");
    }

    if (input.maxExpansions !== undefined) {
      if (
        !Number.isInteger(input.maxExpansions) ||
        input.maxExpansions < 0 ||
        input.maxExpansions > 10
      ) {
        throw new Error("maxExpansions must be an integer between 0 and 10.");
      }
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

    if (input.agentRunId !== undefined && input.agentRunId.trim()) {
      if (!input.agentId || !input.agentId.trim()) {
        throw new Error("agentId is required when agentRunId is provided.");
      }
    }
  }
}

export const searchService = new SearchService();
