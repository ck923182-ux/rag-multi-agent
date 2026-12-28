import type {
  RrfContribution,
  RrfOptions,
  RrfRankedList,
  RrfResultItem,
} from "./rrf.types.js";

export const DEFAULT_RRF_K = 60;

interface MutableRrfEntry {
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  source: RrfResultItem["source"];
  rrfScore: number;
  bestRank: number;
  contributions: RrfContribution[];
}

/**
 * Reciprocal Rank Fusion (Cormack, Clarke, Büttcher 2009):
 *   score(d) = Σ w_i / (k + rank_i(d))
 *
 * Ranks are 1-based. If the same chunkId appears multiple times in a single
 * ranked list, only its best (lowest) rank in that list is counted.
 */
export function reciprocalRankFusion(
  rankedLists: readonly RrfRankedList[],
  options: RrfOptions = {},
): RrfResultItem[] {
  const k = options.k ?? DEFAULT_RRF_K;

  if (!Number.isFinite(k) || k <= 0) {
    throw new Error("RRF constant k must be a positive finite number.");
  }

  if (options.topK !== undefined) {
    if (!Number.isInteger(options.topK) || options.topK < 1) {
      throw new Error("RRF topK must be a positive integer.");
    }
  }

  const fused = new Map<string, MutableRrfEntry>();

  for (const list of rankedLists) {
    const sourceName = list.sourceName.trim();

    if (!sourceName) {
      throw new Error("RRF ranked list sourceName cannot be empty.");
    }

    const weight = list.weight ?? 1.0;

    if (!Number.isFinite(weight) || weight < 0) {
      throw new Error(
        `RRF weight for "${sourceName}" must be a non-negative finite number.`,
      );
    }

    if (weight === 0 || list.items.length === 0) {
      continue;
    }

    const seenInList = new Set<string>();

    for (let index = 0; index < list.items.length; index += 1) {
      const item = list.items[index];

      if (!item || seenInList.has(item.chunkId)) {
        continue;
      }

      seenInList.add(item.chunkId);

      const rank = index + 1;
      const contribution = weight / (k + rank);

      const existing = fused.get(item.chunkId);

      if (existing) {
        existing.rrfScore += contribution;
        existing.bestRank = Math.min(existing.bestRank, rank);
        existing.contributions.push({
          sourceName,
          rank,
          rawScore: item.score,
          weight,
          contribution,
        });
      } else {
        fused.set(item.chunkId, {
          chunkId: item.chunkId,
          documentId: item.documentId,
          versionId: item.versionId,
          chunkIndex: item.chunkIndex,
          content: item.content,
          tokenCount: item.tokenCount,
          source: item.source,
          rrfScore: contribution,
          bestRank: rank,
          contributions: [
            {
              sourceName,
              rank,
              rawScore: item.score,
              weight,
              contribution,
            },
          ],
        });
      }
    }
  }

  const ranked = Array.from(fused.values())
    .map<RrfResultItem>((entry) => ({
      chunkId: entry.chunkId,
      documentId: entry.documentId,
      versionId: entry.versionId,
      chunkIndex: entry.chunkIndex,
      content: entry.content,
      tokenCount: entry.tokenCount,
      source: entry.source,
      rrfScore: entry.rrfScore,
      matchedSources: entry.contributions.map((c) => c.sourceName),
      bestRank: entry.bestRank,
      contributions: entry.contributions,
    }))
    .sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) {
        return b.rrfScore - a.rrfScore;
      }

      if (b.matchedSources.length !== a.matchedSources.length) {
        return b.matchedSources.length - a.matchedSources.length;
      }

      if (a.bestRank !== b.bestRank) {
        return a.bestRank - b.bestRank;
      }

      return a.chunkId.localeCompare(b.chunkId);
    });

  if (options.topK !== undefined) {
    return ranked.slice(0, options.topK);
  }

  return ranked;
}
