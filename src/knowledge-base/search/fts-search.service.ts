
import {
  ftsSearchRepository,
} from "./fts-search.repository.js";

import type {
  FtsSearchInput,
  FtsSearchResponse,
} from "./fts-search.types.js";

export class FtsSearchService {
  async search(
    input: FtsSearchInput,
  ): Promise<FtsSearchResponse> {
    this.validateInput(input);

    const query = input.query.trim();
    const topK = input.topK ?? 5;

    const results = await ftsSearchRepository.search({
      tenantId: input.tenantId.trim(),
      query,
      topK,
    });

    return {
      query,
      totalResults: results.length,
      results,
    };
  }

  private validateInput(input: FtsSearchInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!input.query.trim()) {
      throw new Error("Search query is required.");
    }

    if (input.query.trim().length > 500) {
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
  }
}

export const ftsSearchService = new FtsSearchService();
