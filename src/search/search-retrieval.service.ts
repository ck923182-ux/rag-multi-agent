import { performance } from "node:perf_hooks";

import { searchService } from "./search.service.js";
import type { SearchService } from "./search.service.js";
import type {
  SearchServiceInput,
  SearchServiceResponse,
} from "./search.types.js";
import type {
  FallbackTrigger,
  SearchRetrievalInput,
  SearchRetrievalResponse,
} from "./search-retrieval.types.js";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 100;

export interface SearchRetrievalDependencies {
  search?: Pick<SearchService, "search">;
}

/**
 * Phase 5.4 — Retrieval Executor
 *
 * Executes a SelectedSearchPlan (Phase 5.3) via the unified SearchService (Phase 5.1)
 * with over-fetching for downstream ranking (Phase 5.5) and automatic plan-level
 * fallback when the primary profile errors or returns zero candidates.
 */
export class SearchRetrievalService {
  private readonly search: Pick<SearchService, "search">;

  constructor(deps: SearchRetrievalDependencies = {}) {
    this.search = deps.search ?? searchService;
  }

  async retrieve(
    input: SearchRetrievalInput,
  ): Promise<SearchRetrievalResponse> {
    this.validateInput(input);

    const startedAt = performance.now();
    const tenantId = input.tenantId.trim();
    const query = input.query.trim();
    const topK = input.topK ?? DEFAULT_TOP_K;
    const candidatePoolSize =
      input.candidatePoolSize ?? Math.min(Math.max(topK * 2, 10), MAX_TOP_K);
    const fallbackOnEmpty = input.fallbackOnEmpty ?? true;
    const { plan } = input;

    const canFallback = plan.fallbackProfile !== plan.profile;

    let primaryResponse: SearchServiceResponse | null = null;
    let primaryErrorMessage: string | null = null;

    const primaryInput: SearchServiceInput = {
      tenantId,
      query,
      topK: candidatePoolSize,
      profile: plan.profile,
      enableQueryExpansion: plan.enableQueryExpansion,
      enableReranking: plan.enableReranking,
      maxExpansions: plan.maxExpansions,
      fuzzyThreshold: plan.fuzzyThreshold,
    };

    if (input.agentId !== undefined && input.agentId.trim()) {
      primaryInput.agentId = input.agentId.trim();
    }

    if (input.agentRunId !== undefined && input.agentRunId.trim()) {
      primaryInput.agentRunId = input.agentRunId.trim();
    }

    try {
      primaryResponse = await this.search.search(primaryInput);
    } catch (error) {
      primaryErrorMessage =
        error instanceof Error ? error.message : String(error);

      if (!canFallback) {
        throw error;
      }
    }

    let fallbackTrigger: FallbackTrigger = "none";
    let fallbackReason: string | null = null;
    let activeResponse: SearchServiceResponse | null = primaryResponse;
    let executedProfile = plan.profile;

    const shouldRunFallback =
      canFallback &&
      (primaryErrorMessage !== null ||
        (fallbackOnEmpty &&
          primaryResponse !== null &&
          primaryResponse.totalResults === 0));

    if (shouldRunFallback) {
      fallbackTrigger =
        primaryErrorMessage !== null ? "primary_error" : "empty_results";
      fallbackReason =
        primaryErrorMessage !== null
          ? `Primary profile "${plan.profile}" failed: ${primaryErrorMessage}`
          : `Primary profile "${plan.profile}" returned 0 results.`;

      const fallbackInput: SearchServiceInput = {
        tenantId,
        query,
        topK: candidatePoolSize,
        profile: plan.fallbackProfile,
        enableQueryExpansion: false,
        enableReranking: plan.enableReranking,
        fuzzyThreshold: plan.fuzzyThreshold,
      };

      if (input.agentId !== undefined && input.agentId.trim()) {
        fallbackInput.agentId = input.agentId.trim();
      }

      if (input.agentRunId !== undefined && input.agentRunId.trim()) {
        fallbackInput.agentRunId = input.agentRunId.trim();
      }

      activeResponse = await this.search.search(fallbackInput);
      executedProfile = plan.fallbackProfile;
    }

    if (!activeResponse) {
      throw new Error("Search retrieval did not produce a response.");
    }

    const combinedTimings =
      primaryResponse && fallbackTrigger === "empty_results"
        ? [...primaryResponse.timings, ...activeResponse.timings]
        : activeResponse.timings;

    const combinedErrors =
      primaryResponse && fallbackTrigger === "empty_results"
        ? [...primaryResponse.errors, ...activeResponse.errors]
        : primaryErrorMessage !== null
          ? [
              ...activeResponse.errors,
              {
                strategy: plan.strategies[0] ?? "fts",
                message: primaryErrorMessage,
              },
            ]
          : activeResponse.errors;

    return {
      requestId: activeResponse.requestId,
      tenantId,
      query,
      plannedProfile: plan.profile,
      executedProfile,
      fallbackProfile: plan.fallbackProfile,
      usedPlanFallback: fallbackTrigger !== "none",
      fallbackTrigger,
      fallbackReason,
      candidatePoolSize,
      totalCandidates: activeResponse.results.length,
      latencyMs: Number((performance.now() - startedAt).toFixed(2)),
      strategiesRequested: activeResponse.strategiesRequested,
      strategiesSucceeded: activeResponse.strategiesSucceeded,
      timings: combinedTimings,
      errors: combinedErrors,
      candidates: activeResponse.results,
    };
  }

  private validateInput(input: SearchRetrievalInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!input.query.trim()) {
      throw new Error("Search query is required.");
    }

    const topK = input.topK ?? DEFAULT_TOP_K;
    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new Error(`topK must be an integer between 1 and ${MAX_TOP_K}.`);
    }

    if (input.candidatePoolSize !== undefined) {
      if (
        !Number.isInteger(input.candidatePoolSize) ||
        input.candidatePoolSize < 1 ||
        input.candidatePoolSize > MAX_TOP_K
      ) {
        throw new Error(
          `candidatePoolSize must be an integer between 1 and ${MAX_TOP_K}.`,
        );
      }
    }
  }
}

export const searchRetrievalService = new SearchRetrievalService();
