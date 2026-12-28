import {
  fuzzySearchRepository,
} from "./fuzzy-search.repository.js";

import type {
  FuzzySearchRepository,
} from "./fuzzy-search.repository.js";

import type {
  FuzzySearchInput,
  FuzzySearchResponse,
} from "./fuzzy-search.types.js";

export class FuzzySearchService {
  constructor(
    private readonly repository: Pick<
      FuzzySearchRepository,
      "search"
    > = fuzzySearchRepository,
  ) {}

  async search(
    input: FuzzySearchInput,
  ): Promise<FuzzySearchResponse> {
    this.validateInput(input);

    const query = input.query.trim();
    const topK = input.topK ?? 5;
    const threshold = input.threshold ?? 0.30;

    const results = await this.repository.search({
      tenantId: input.tenantId.trim(),
      query,
      topK,
      threshold,
    });

    return {
      query,
      totalResults: results.length,
      results,
    };
  }

  private validateInput(input: FuzzySearchInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    const query = input.query.trim();

    if (!query) {
      throw new Error("Search query is required.");
    }

    if (query.length < 3) {
      throw new Error(
        "Fuzzy search query must contain at least 3 characters.",
      );
    }

    if (query.length > 500) {
      throw new Error(
        "Search query must not exceed 500 characters.",
      );
    }

    const topK = input.topK ?? 5;

    if (
      !Number.isInteger(topK) ||
      topK < 1 ||
      topK > 100
    ) {
      throw new Error(
        "topK must be an integer between 1 and 100.",
      );
    }

    const threshold = input.threshold ?? 0.30;

    if (
      !Number.isFinite(threshold) ||
      threshold < 0 ||
      threshold > 1
    ) {
      throw new Error(
        "Threshold must be a number between 0 and 1.",
      );
    }
  }
}

export const fuzzySearchService = new FuzzySearchService();
