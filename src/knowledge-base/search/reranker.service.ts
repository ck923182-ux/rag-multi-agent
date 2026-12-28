import { performance } from "node:perf_hooks";

import type { SearchCandidate } from "./search-common.types.js";
import type {
  RerankOptions,
  RerankResult,
  RerankedCandidate,
  RerankerProvider,
} from "./reranker.types.js";

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "do",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "what",
  "when",
  "where",
  "which",
  "with",
]);

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string, removeStopwords = true): string[] {
  const normalized = normalizeText(text);
  if (!normalized) {
    return [];
  }

  const rawTokens = normalized.split(" ");
  if (!removeStopwords) {
    return rawTokens;
  }

  const filtered = rawTokens.filter((token) => token.length > 1 && !STOPWORDS.has(token));
  return filtered.length > 0 ? filtered : rawTokens;
}

function normalizeBaseScores(candidates: readonly SearchCandidate[]): number[] {
  if (candidates.length === 0) {
    return [];
  }

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const candidate of candidates) {
    if (candidate.score < min) min = candidate.score;
    if (candidate.score > max) max = candidate.score;
  }

  const range = max - min;

  return candidates.map((candidate) => {
    if (range === 0) {
      return candidate.score > 0 ? 1 : 0;
    }
    return (candidate.score - min) / range;
  });
}

function computeProximityScore(
  queryTokens: readonly string[],
  contentTokens: readonly string[],
): number {
  if (queryTokens.length < 2 || contentTokens.length === 0) {
    return 0;
  }

  const firstPositions = new Map<string, number>();

  for (let idx = 0; idx < contentTokens.length; idx += 1) {
    const token = contentTokens[idx];
    if (token && !firstPositions.has(token)) {
      firstPositions.set(token, idx);
    }
  }

  const matchedPositions: number[] = [];
  for (const token of queryTokens) {
    const pos = firstPositions.get(token);
    if (pos !== undefined) {
      matchedPositions.push(pos);
    }
  }

  if (matchedPositions.length < 2) {
    return 0;
  }

  const minPos = Math.min(...matchedPositions);
  const maxPos = Math.max(...matchedPositions);
  const span = maxPos - minPos + 1;
  const idealSpan = matchedPositions.length;

  // Higher score when matched query tokens appear tightly together.
  const tightness = Math.min(1, idealSpan / span);

  // Small bonus if tokens appear in the same relative order as the query.
  let orderedPairs = 0;
  for (let i = 1; i < matchedPositions.length; i += 1) {
    if (matchedPositions[i]! > matchedPositions[i - 1]!) {
      orderedPairs += 1;
    }
  }
  const orderBonus = orderedPairs / (matchedPositions.length - 1);

  return Number((tightness * 0.7 + orderBonus * 0.3).toFixed(4));
}

export interface LexicalRerankerWeights {
  baseScore?: number;
  termCoverage?: number;
  exactPhrase?: number;
  titleMatch?: number;
  proximity?: number;
}

const DEFAULT_WEIGHTS: Required<LexicalRerankerWeights> = {
  baseScore: 0.45,
  termCoverage: 0.25,
  exactPhrase: 0.15,
  titleMatch: 0.10,
  proximity: 0.05,
};

/**
 * Zero-dependency local reranker combining normalized retrieval score,
 * query term coverage, exact phrase bonus, title overlap, and term proximity.
 * Designed behind the RerankerProvider interface so a cross-encoder or
 * hosted reranker (e.g. Cohere / Jina / BGE) can be swapped in later.
 */
export class LexicalSemanticReranker implements RerankerProvider {
  readonly name = "local-lexical-reranker";
  private readonly weights: Required<LexicalRerankerWeights>;

  constructor(weights: LexicalRerankerWeights = {}) {
    this.weights = {
      baseScore: weights.baseScore ?? DEFAULT_WEIGHTS.baseScore,
      termCoverage: weights.termCoverage ?? DEFAULT_WEIGHTS.termCoverage,
      exactPhrase: weights.exactPhrase ?? DEFAULT_WEIGHTS.exactPhrase,
      titleMatch: weights.titleMatch ?? DEFAULT_WEIGHTS.titleMatch,
      proximity: weights.proximity ?? DEFAULT_WEIGHTS.proximity,
    };
  }

  async rerank(
    query: string,
    candidates: readonly SearchCandidate[],
    options: RerankOptions = {},
  ): Promise<RerankedCandidate[]> {
    if (candidates.length === 0) {
      return [];
    }

    const normalizedQuery = normalizeText(query);
    const queryTokens = Array.from(new Set(tokenize(query, true)));
    const normalizedBases = normalizeBaseScores(candidates);

    const scored: RerankedCandidate[] = candidates.map((candidate, index) => {
      const normalizedContent = normalizeText(candidate.content);
      const normalizedTitle = normalizeText(candidate.source.documentTitle);
      const contentTokens = tokenize(candidate.content, false);
      const contentTokenSet = new Set(contentTokens);
      const titleTokenSet = new Set(tokenize(candidate.source.documentTitle, true));

      const baseScoreNormalized = normalizedBases[index] ?? 0;

      const matchedQueryTokens = queryTokens.filter((token) =>
        contentTokenSet.has(token),
      ).length;
      const termCoverage =
        queryTokens.length > 0 ? matchedQueryTokens / queryTokens.length : 0;

      const exactPhraseMatch =
        normalizedQuery.length > 0 && normalizedContent.includes(normalizedQuery)
          ? 1
          : 0;

      const matchedTitleTokens = queryTokens.filter((token) =>
        titleTokenSet.has(token),
      ).length;
      const titleMatch =
        queryTokens.length > 0
          ? matchedTitleTokens / queryTokens.length
          : normalizedQuery.length > 0 && normalizedTitle.includes(normalizedQuery)
            ? 1
            : 0;

      const termProximity = computeProximityScore(queryTokens, contentTokens);

      const rerankScore =
        this.weights.baseScore * baseScoreNormalized +
        this.weights.termCoverage * termCoverage +
        this.weights.exactPhrase * exactPhraseMatch +
        this.weights.titleMatch * titleMatch +
        this.weights.proximity * termProximity;

      return {
        ...candidate,
        score: rerankScore,
        originalRank: index + 1,
        newRank: index + 1,
        baseScore: candidate.score,
        rerankScore,
        breakdown: {
          baseScoreNormalized: Number(baseScoreNormalized.toFixed(4)),
          termCoverage: Number(termCoverage.toFixed(4)),
          exactPhraseMatch,
          titleMatch: Number(titleMatch.toFixed(4)),
          termProximity,
        },
      };
    });

    const filtered =
      options.minScore !== undefined
        ? scored.filter((item) => item.rerankScore >= options.minScore!)
        : scored;

    filtered.sort((a, b) => {
      if (b.rerankScore !== a.rerankScore) {
        return b.rerankScore - a.rerankScore;
      }
      if (a.originalRank !== b.originalRank) {
        return a.originalRank - b.originalRank;
      }
      return a.chunkId.localeCompare(b.chunkId);
    });

    const truncated =
      options.topK !== undefined ? filtered.slice(0, options.topK) : filtered;

    return truncated.map((item, idx) => ({
      ...item,
      newRank: idx + 1,
    }));
  }
}

export class NoOpReranker implements RerankerProvider {
  readonly name = "noop-reranker";

  async rerank(
    _query: string,
    candidates: readonly SearchCandidate[],
    options: RerankOptions = {},
  ): Promise<RerankedCandidate[]> {
    const normalizedBases = normalizeBaseScores(candidates);

    const mapped: RerankedCandidate[] = candidates.map((candidate, index) => ({
      ...candidate,
      originalRank: index + 1,
      newRank: index + 1,
      baseScore: candidate.score,
      rerankScore: candidate.score,
      breakdown: {
        baseScoreNormalized: Number((normalizedBases[index] ?? 0).toFixed(4)),
        termCoverage: 0,
        exactPhraseMatch: 0,
        titleMatch: 0,
        termProximity: 0,
      },
    }));

    const filtered =
      options.minScore !== undefined
        ? mapped.filter((item) => item.rerankScore >= options.minScore!)
        : mapped;

    const truncated =
      options.topK !== undefined ? filtered.slice(0, options.topK) : filtered;

    return truncated.map((item, idx) => ({
      ...item,
      newRank: idx + 1,
    }));
  }
}

export class RerankerService {
  constructor(
    private readonly provider: RerankerProvider = new LexicalSemanticReranker(),
  ) {}

  async rerank(
    query: string,
    candidates: readonly SearchCandidate[],
    options: RerankOptions = {},
  ): Promise<RerankResult> {
    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
      throw new Error("Rerank query cannot be empty.");
    }

    if (options.topK !== undefined) {
      if (!Number.isInteger(options.topK) || options.topK < 1) {
        throw new Error("Rerank topK must be a positive integer.");
      }
    }

    if (options.minScore !== undefined && !Number.isFinite(options.minScore)) {
      throw new Error("Rerank minScore must be a finite number.");
    }

    const startedAt = performance.now();
    const results = await this.provider.rerank(
      trimmedQuery,
      candidates,
      options,
    );

    return {
      query: trimmedQuery,
      provider: this.provider.name,
      totalCandidates: candidates.length,
      totalResults: results.length,
      latencyMs: Number((performance.now() - startedAt).toFixed(2)),
      results,
    };
  }
}

export const rerankerService = new RerankerService();
