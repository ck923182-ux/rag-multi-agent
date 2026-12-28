import type { SearchServiceResult } from "./search.types.js";
import type {
  RankedSearchResult,
  SearchRankingOptions,
  SearchRankingResponse,
} from "./search-ranking.types.js";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 100;
const DEFAULT_MAX_CHUNKS_PER_DOC = 2;
const DEFAULT_CONSENSUS_WEIGHT = 0.15;
const MAX_EXPECTED_STRATEGIES = 3;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Phase 5.5 — Search Agent Ranking
 *
 * Refines candidates returned by SearchRetrievalService (Phase 5.4):
 *   1. Deduplicates repeated chunkIds (keeps highest retrieval score)
 *   2. Normalizes retrieval scores to [0, 1]
 *   3. Applies a bounded multi-retriever consensus bonus
 *   4. Applies minScore filtering
 *   5. Applies per-document diversity capping (backfilling if needed to satisfy topK)
 *   6. Computes sequential finalRank, rankDelta, and calibrated confidence
 */
export class SearchRankingService {
  rank(
    query: string,
    candidates: readonly SearchServiceResult[],
    options: SearchRankingOptions = {},
  ): SearchRankingResponse {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      throw new Error("Ranking query cannot be empty.");
    }

    const topK = options.topK ?? DEFAULT_TOP_K;
    const maxChunksPerDocument =
      options.maxChunksPerDocument ?? DEFAULT_MAX_CHUNKS_PER_DOC;
    const consensusWeight = options.consensusWeight ?? DEFAULT_CONSENSUS_WEIGHT;

    this.validateOptions(topK, maxChunksPerDocument, consensusWeight, options.minScore);

    if (candidates.length === 0) {
      return {
        query: trimmedQuery,
        totalInputCandidates: 0,
        duplicatesRemoved: 0,
        filteredByMinScore: 0,
        deferredByDiversity: 0,
        totalResults: 0,
        results: [],
      };
    }

    // 1. Deduplicate by chunkId, preserving highest-scoring entry.
    const dedupedMap = new Map<
      string,
      { item: SearchServiceResult; retrievalRank: number }
    >();
    let duplicatesRemoved = 0;

    for (let index = 0; index < candidates.length; index += 1) {
      const item = candidates[index];
      if (!item) continue;

      const existing = dedupedMap.get(item.chunkId);
      if (existing) {
        duplicatesRemoved += 1;
        if (item.score > existing.item.score) {
          dedupedMap.set(item.chunkId, { item, retrievalRank: index + 1 });
        }
      } else {
        dedupedMap.set(item.chunkId, { item, retrievalRank: index + 1 });
      }
    }

    const deduped = Array.from(dedupedMap.values());

    // 2. Min-max normalize retrieval scores across unique candidates.
    let minScore = Number.POSITIVE_INFINITY;
    let maxScore = Number.NEGATIVE_INFINITY;

    for (const entry of deduped) {
      if (entry.item.score < minScore) minScore = entry.item.score;
      if (entry.item.score > maxScore) maxScore = entry.item.score;
    }

    const range = maxScore - minScore;

    // 3. Score with consensus bonus.
    const baseWeight = 1 - consensusWeight;
    const scored = deduped.map(({ item, retrievalRank }) => {
      const normalizedBaseScore =
        range === 0 ? (item.score > 0 ? 1 : 0) : (item.score - minScore) / range;

      const uniqueStrategyCount = new Set(item.matchedBy).size;
      const consensusRatio = clamp01(
        uniqueStrategyCount <= 1
          ? 0
          : (uniqueStrategyCount - 1) / (MAX_EXPECTED_STRATEGIES - 1),
      );
      const consensusBonus = consensusWeight * consensusRatio;
      const finalScore = clamp01(baseWeight * normalizedBaseScore + consensusBonus);

      return {
        item,
        retrievalRank,
        normalizedBaseScore,
        consensusBonus,
        finalScore,
      };
    });

    // 4. Filter by minScore if provided.
    let filteredByMinScore = 0;
    const eligible =
      options.minScore !== undefined
        ? scored.filter((entry) => {
            if (entry.finalScore >= options.minScore!) {
              return true;
            }
            filteredByMinScore += 1;
            return false;
          })
        : scored;

    // 5. Deterministic sort by finalScore DESC, retrievalRank ASC, chunkId ASC.
    eligible.sort((a, b) => {
      if (b.finalScore !== a.finalScore) {
        return b.finalScore - a.finalScore;
      }
      if (a.retrievalRank !== b.retrievalRank) {
        return a.retrievalRank - b.retrievalRank;
      }
      return a.item.chunkId.localeCompare(b.item.chunkId);
    });

    // 6. Per-document diversity cap with backfill if topK is not yet filled.
    const docCounts = new Map<string, number>();
    const selected: typeof eligible = [];
    const deferred: typeof eligible = [];

    for (const entry of eligible) {
      if (selected.length >= topK) {
        break;
      }

      const count = docCounts.get(entry.item.documentId) ?? 0;
      if (count < maxChunksPerDocument) {
        selected.push(entry);
        docCounts.set(entry.item.documentId, count + 1);
      } else {
        deferred.push(entry);
      }
    }

    const deferredByDiversity = deferred.length;

    for (const entry of deferred) {
      if (selected.length >= topK) {
        break;
      }
      selected.push(entry);
    }

    // 7. Build final ranked output with rank delta and calibrated confidence.
    const results: RankedSearchResult[] = selected.map((entry, idx) => {
      const finalRank = idx + 1;
      const finalScoreRounded = round4(entry.finalScore);
      const confidence = round4(
        clamp01(
          entry.finalScore * 0.8 +
            (entry.item.score > 0 ? Math.min(entry.item.score, 1) * 0.2 : 0),
        ),
      );

      return {
        chunkId: entry.item.chunkId,
        documentId: entry.item.documentId,
        versionId: entry.item.versionId,
        chunkIndex: entry.item.chunkIndex,
        content: entry.item.content,
        tokenCount: entry.item.tokenCount,
        retrievalRank: entry.retrievalRank,
        finalRank,
        rankDelta: entry.retrievalRank - finalRank,
        score: finalScoreRounded,
        confidence,
        matchedBy: entry.item.matchedBy,
        matchedQueries: entry.item.matchedQueries,
        breakdown: {
          retrievalScore: round4(entry.item.score),
          normalizedBaseScore: round4(entry.normalizedBaseScore),
          consensusBonus: round4(entry.consensusBonus),
          finalScore: finalScoreRounded,
        },
        source: entry.item.source,
      };
    });

    return {
      query: trimmedQuery,
      totalInputCandidates: candidates.length,
      duplicatesRemoved,
      filteredByMinScore,
      deferredByDiversity,
      totalResults: results.length,
      results,
    };
  }

  private validateOptions(
    topK: number,
    maxChunksPerDocument: number,
    consensusWeight: number,
    minScore?: number,
  ): void {
    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new Error(`topK must be an integer between 1 and ${MAX_TOP_K}.`);
    }

    if (!Number.isInteger(maxChunksPerDocument) || maxChunksPerDocument < 1) {
      throw new Error("maxChunksPerDocument must be a positive integer.");
    }

    if (
      !Number.isFinite(consensusWeight) ||
      consensusWeight < 0 ||
      consensusWeight > 0.5
    ) {
      throw new Error("consensusWeight must be a number between 0 and 0.5.");
    }

    if (
      minScore !== undefined &&
      (!Number.isFinite(minScore) || minScore < 0 || minScore > 1)
    ) {
      throw new Error("minScore must be a number between 0 and 1.");
    }
  }
}

export const searchRankingService = new SearchRankingService();
