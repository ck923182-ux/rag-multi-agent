import type { SearchStrategyName } from "../knowledge-base/search/index.js";
import type { RankedSearchResult } from "./search-ranking.types.js";
import type {
  EvidenceBuildInput,
  EvidenceBuildOptions,
  EvidenceCitation,
  EvidenceItem,
  EvidenceMetadata,
  EvidenceQuality,
  SearchEvidenceOutput,
} from "./search-evidence.types.js";

const DEFAULT_MAX_EVIDENCE_ITEMS = 5;
const MAX_EVIDENCE_ITEMS_LIMIT = 100;
const DEFAULT_MAX_CONTEXT_CHARACTERS = 12000;
const DEFAULT_MAX_EXCERPT_CHARACTERS = 280;
const DEFAULT_MIN_CONFIDENCE = 0;
const DEFAULT_LOW_CONFIDENCE_THRESHOLD = 0.45;
const MIN_QUERY_TERM_LENGTH = 3;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function extractQueryTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const raw of query.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length >= MIN_QUERY_TERM_LENGTH && !seen.has(raw)) {
      seen.add(raw);
      terms.push(raw);
    }
  }

  return terms;
}

function buildExcerpt(
  content: string,
  query: string,
  maxCharacters: number,
): string {
  const compact = content.replace(/\s+/g, " ").trim();
  if (compact.length <= maxCharacters) {
    return compact;
  }

  // Reserve room for leading/trailing ellipsis when slicing mid-text.
  const queryLower = query.toLowerCase();
  const compactLower = compact.toLowerCase();
  const terms = extractQueryTerms(query);

  let matchIndex = -1;
  for (const term of [queryLower.trim(), ...terms]) {
    if (!term) continue;
    const idx = compactLower.indexOf(term);
    if (idx !== -1) {
      matchIndex = idx;
      break;
    }
  }

  let start = 0;
  if (matchIndex > 0) {
    const contextBefore = Math.floor(maxCharacters * 0.3);
    start = Math.max(0, matchIndex - contextBefore);
    if (start > 0) {
      const nextSpace = compact.indexOf(" ", start);
      if (nextSpace !== -1 && nextSpace < matchIndex) {
        start = nextSpace + 1;
      }
    }
  }

  const hasPrefix = start > 0;
  const available = Math.max(1, maxCharacters - (hasPrefix ? 1 : 0));
  let end = start + available;
  const hasSuffix = end < compact.length;

  if (hasSuffix) {
    end = Math.max(start + 1, end - 1);
    const lastSpace = compact.lastIndexOf(" ", end);
    if (lastSpace > start + Math.floor(available * 0.5)) {
      end = lastSpace;
    }
  } else {
    end = compact.length;
  }

  const slice = compact.slice(start, end).trim();
  return `${hasPrefix ? "…" : ""}${slice}${hasSuffix ? "…" : ""}`;
}

function computeOverallConfidence(items: readonly EvidenceItem[]): number {
  if (items.length === 0) {
    return 0;
  }

  // Position-weighted average: rank #1 carries highest weight (1 / rank).
  let weightedSum = 0;
  let totalWeight = 0;

  for (const item of items) {
    const weight = 1 / item.rank;
    weightedSum += clamp01(item.confidence) * weight;
    totalWeight += weight;
  }

  return round4(totalWeight > 0 ? weightedSum / totalWeight : 0);
}

/**
 * Phase 5.6 — Evidence Output Builder
 *
 * Packages ranked Search Agent results (Phase 5.5) together with optional
 * upstream metadata (Phases 5.2–5.4) into a citation-backed, LLM-ready
 * SearchEvidenceOutput for downstream domain agents (Phase 6), orchestrator
 * synthesis (Phase 7), observability (Phase 11), and KB gap tracking (Phase 12).
 */
export class SearchEvidenceService {
  build(input: EvidenceBuildInput): SearchEvidenceOutput {
    this.validateInput(input);

    const tenantId = input.tenantId.trim();
    const query = input.query.trim();
    const options = input.options ?? {};

    const maxEvidenceItems =
      options.maxEvidenceItems ?? DEFAULT_MAX_EVIDENCE_ITEMS;
    const maxContextCharacters =
      options.maxContextCharacters ?? DEFAULT_MAX_CONTEXT_CHARACTERS;
    const maxExcerptCharacters =
      options.maxExcerptCharacters ?? DEFAULT_MAX_EXCERPT_CHARACTERS;
    const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
    const lowConfidenceThreshold =
      options.lowConfidenceThreshold ?? DEFAULT_LOW_CONFIDENCE_THRESHOLD;

    const eligible: RankedSearchResult[] = [];
    let filteredByConfidence = 0;

    for (const result of input.ranking.results) {
      if (result.confidence < minConfidence) {
        filteredByConfidence += 1;
        continue;
      }
      eligible.push(result);
    }

    const items: EvidenceItem[] = [];
    const citations: EvidenceCitation[] = [];
    const contextSections: string[] = [];
    const uniqueDocuments = new Set<string>();

    let currentContextLength = 0;
    let truncated = false;

    for (const result of eligible) {
      if (items.length >= maxEvidenceItems) {
        truncated = true;
        break;
      }

      const rank = items.length + 1;
      const citationId = `S${rank}`;
      const citationLabel = `[${citationId}] ${result.source.documentTitle}`;
      const section = this.formatContextSection(result, citationId);
      const separator = contextSections.length > 0 ? "\n\n" : "";
      const requiredLength = separator.length + section.length;

      if (currentContextLength + requiredLength > maxContextCharacters) {
        truncated = true;
        break;
      }

      const item: EvidenceItem = {
        citationId,
        citationLabel,
        rank,
        chunkId: result.chunkId,
        documentId: result.documentId,
        versionId: result.versionId,
        chunkIndex: result.chunkIndex,
        content: result.content,
        excerpt: buildExcerpt(result.content, query, maxExcerptCharacters),
        tokenCount: result.tokenCount,
        score: round4(result.score),
        confidence: round4(clamp01(result.confidence)),
        matchedBy: [...result.matchedBy],
        matchedQueries: [...result.matchedQueries],
        source: { ...result.source },
      };

      const citation: EvidenceCitation = {
        citationId,
        chunkId: item.chunkId,
        documentId: item.documentId,
        versionId: item.versionId,
        documentTitle: item.source.documentTitle,
        sourceType: item.source.sourceType,
        sourceUrl: item.source.sourceUrl,
        chunkIndex: item.chunkIndex,
        confidence: item.confidence,
      };

      items.push(item);
      citations.push(citation);
      contextSections.push(section);
      uniqueDocuments.add(item.documentId);
      currentContextLength += requiredLength;
    }

    const strategiesSet = new Set<SearchStrategyName>();
    if (input.retrieval) {
      for (const strategy of input.retrieval.strategiesSucceeded) {
        strategiesSet.add(strategy);
      }
    }
    for (const item of items) {
      for (const strategy of item.matchedBy) {
        strategiesSet.add(strategy);
      }
    }

    const overallConfidence = computeOverallConfidence(items);
    const topConfidence = items[0]?.confidence ?? 0;
    const hasEvidence = items.length > 0;

    const quality: EvidenceQuality = {
      hasEvidence,
      isLowConfidence:
        !hasEvidence || overallConfidence < lowConfidenceThreshold,
      overallConfidence,
      topConfidence,
      uniqueDocumentCount: uniqueDocuments.size,
      strategiesUsed: [...strategiesSet],
      usedFallback: input.retrieval?.usedPlanFallback ?? false,
      truncated,
      filteredByConfidence,
    };

    const metadata: EvidenceMetadata = {
      totalCandidatesEvaluated: input.ranking.totalInputCandidates,
      duplicatesRemoved: input.ranking.duplicatesRemoved,
      deferredByDiversity: input.ranking.deferredByDiversity,
    };

    if (input.retrieval) {
      metadata.requestId = input.retrieval.requestId;
      metadata.plannedProfile = input.retrieval.plannedProfile;
      metadata.executedProfile = input.retrieval.executedProfile;
      metadata.fallbackTrigger = input.retrieval.fallbackTrigger;
      metadata.retrievalLatencyMs = input.retrieval.latencyMs;
    } else if (input.plan) {
      metadata.plannedProfile = input.plan.profile;
    }

    if (input.classification) {
      metadata.intent = input.classification.primaryIntent;
      metadata.classificationConfidence = input.classification.confidence;
    }

    if (options.agentId !== undefined) {
      metadata.agentId = options.agentId;
    }

    if (options.agentRunId !== undefined) {
      metadata.agentRunId = options.agentRunId;
    }

    return {
      schemaVersion: "1.0",
      tenantId,
      query,
      generatedAt: new Date().toISOString(),
      items,
      citations,
      formattedContext: contextSections.join("\n\n"),
      quality,
      metadata,
    };
  }

  private formatContextSection(
    result: RankedSearchResult,
    citationId: string,
  ): string {
    const sourceUrl = result.source.sourceUrl
      ? `Source URL: ${result.source.sourceUrl}`
      : "Source URL: Not available";

    const strategies =
      result.matchedBy.length > 0 ? result.matchedBy.join(", ") : "none";

    return [
      `[${citationId}]`,
      `Document: ${result.source.documentTitle}`,
      `Source Type: ${result.source.sourceType}`,
      `Chunk Index: ${result.chunkIndex}`,
      `Score: ${result.score.toFixed(4)}`,
      `Confidence: ${result.confidence.toFixed(4)}`,
      `Matched By: ${strategies}`,
      sourceUrl,
      "",
      "Content:",
      result.content,
    ].join("\n");
  }

  private validateInput(input: EvidenceBuildInput): void {
    if (!input.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!input.query.trim()) {
      throw new Error("Evidence query cannot be empty.");
    }

    this.validateOptions(input.options ?? {});
  }

  private validateOptions(options: EvidenceBuildOptions): void {
    const maxEvidenceItems =
      options.maxEvidenceItems ?? DEFAULT_MAX_EVIDENCE_ITEMS;
    if (
      !Number.isInteger(maxEvidenceItems) ||
      maxEvidenceItems < 1 ||
      maxEvidenceItems > MAX_EVIDENCE_ITEMS_LIMIT
    ) {
      throw new Error(
        `maxEvidenceItems must be an integer between 1 and ${MAX_EVIDENCE_ITEMS_LIMIT}.`,
      );
    }

    const maxContextCharacters =
      options.maxContextCharacters ?? DEFAULT_MAX_CONTEXT_CHARACTERS;
    if (
      !Number.isInteger(maxContextCharacters) ||
      maxContextCharacters <= 0
    ) {
      throw new Error("maxContextCharacters must be a positive integer.");
    }

    const maxExcerptCharacters =
      options.maxExcerptCharacters ?? DEFAULT_MAX_EXCERPT_CHARACTERS;
    if (
      !Number.isInteger(maxExcerptCharacters) ||
      maxExcerptCharacters <= 0
    ) {
      throw new Error("maxExcerptCharacters must be a positive integer.");
    }

    const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
    if (
      !Number.isFinite(minConfidence) ||
      minConfidence < 0 ||
      minConfidence > 1
    ) {
      throw new Error("minConfidence must be a finite number between 0 and 1.");
    }

    const lowConfidenceThreshold =
      options.lowConfidenceThreshold ?? DEFAULT_LOW_CONFIDENCE_THRESHOLD;
    if (
      !Number.isFinite(lowConfidenceThreshold) ||
      lowConfidenceThreshold < 0 ||
      lowConfidenceThreshold > 1
    ) {
      throw new Error(
        "lowConfidenceThreshold must be a finite number between 0 and 1.",
      );
    }
  }
}

export const searchEvidenceService = new SearchEvidenceService();
