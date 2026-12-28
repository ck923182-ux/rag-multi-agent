import { SEARCH_PROFILES } from "../knowledge-base/search/index.js";

import type { ProductionSearchProfile } from "../knowledge-base/search/index.js";
import type { QueryClassificationResult } from "./query-classifier.types.js";
import type {
  SelectedSearchPlan,
  StrategySelectionOptions,
} from "./strategy-selector.types.js";

const DEFAULT_FUZZY_THRESHOLD = 0.30;
const TYPO_FUZZY_THRESHOLD = 0.25;

function defaultFallbackFor(
  profile: ProductionSearchProfile,
): ProductionSearchProfile {
  switch (profile) {
    case "exact":
      return "keyword";
    case "keyword":
      return "fuzzy";
    case "fuzzy":
      return "keyword";
    case "semantic":
      return "keyword";
    case "hybrid_weighted":
      return "keyword";
    case "hybrid_rrf":
      return "keyword";
    case "production_default":
      return "keyword";
  }
}

/**
 * Phase 5.3 — Strategy Selector
 *
 * Maps a QueryClassificationResult (Phase 5.2) into an executable
 * SelectedSearchPlan backed by Phase 4 ProductionSearchService profiles.
 */
export class StrategySelectorService {
  select(
    classification: QueryClassificationResult,
    options: StrategySelectionOptions = {},
  ): SelectedSearchPlan {
    this.validateOptions(options);

    const allowExpansion = options.allowQueryExpansion ?? true;
    const allowReranking = options.allowReranking ?? true;

    // 1. Explicit caller override takes precedence.
    if (options.preferredProfile !== undefined) {
      const profile = options.preferredProfile;
      const profileConfig = SEARCH_PROFILES[profile];

      return {
        profile,
        strategies: [...profileConfig.strategies],
        fallbackProfile: defaultFallbackFor(profile),
        enableQueryExpansion:
          allowExpansion && profileConfig.enableQueryExpansion,
        enableReranking: allowReranking && profileConfig.enableReranking,
        maxExpansions: profileConfig.enableQueryExpansion ? 2 : 0,
        fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
        basedOnIntent: classification.primaryIntent,
        confidence: classification.confidence,
        wasOverridden: true,
        reason: `Explicitly overridden to profile "${profile}".`,
      };
    }

    const { primaryIntent, secondaryIntents, confidence, signals } =
      classification;

    // 2. Intent-driven strategy selection.
    switch (primaryIntent) {
      case "exact_lookup": {
        // Mixed question containing an identifier (e.g. "Where is my order ORD-98765?")
        // would fail a literal SQL substring match on the full sentence, so use hybrid RRF.
        if (
          secondaryIntents.includes("semantic_question") &&
          signals.tokenCount >= 4
        ) {
          return {
            profile: "hybrid_rrf",
            strategies: [...SEARCH_PROFILES.hybrid_rrf.strategies],
            fallbackProfile: "keyword",
            enableQueryExpansion: false,
            enableReranking: allowReranking,
            maxExpansions: 0,
            fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
            basedOnIntent: primaryIntent,
            confidence,
            wasOverridden: false,
            reason:
              "Query combines an exact identifier with natural-language phrasing; selected hybrid_rrf with reranking.",
          };
        }

        return {
          profile: "exact",
          strategies: [...SEARCH_PROFILES.exact.strategies],
          fallbackProfile: "keyword",
          enableQueryExpansion: false,
          enableReranking: false,
          maxExpansions: 0,
          fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
          basedOnIntent: primaryIntent,
          confidence,
          wasOverridden: false,
          reason: signals.hasIdentifierPattern
            ? "Detected exact identifier pattern; selected SQL exact lookup with keyword fallback."
            : "Detected quoted exact phrase; selected SQL exact lookup with keyword fallback.",
        };
      }

      case "typo_suspected": {
        return {
          profile: "hybrid_rrf",
          strategies: [...SEARCH_PROFILES.hybrid_rrf.strategies],
          fallbackProfile: "fuzzy",
          enableQueryExpansion: false,
          enableReranking: allowReranking,
          maxExpansions: 0,
          fuzzyThreshold: options.fuzzyThreshold ?? TYPO_FUZZY_THRESHOLD,
          basedOnIntent: primaryIntent,
          confidence,
          wasOverridden: false,
          reason:
            "Suspected spelling error(s) detected; selected hybrid_rrf with lowered fuzzy threshold and expansion disabled.",
        };
      }

      case "keyword": {
        // If classification confidence is low, widen to hybrid_rrf for safer recall.
        if (confidence < 0.72) {
          return {
            profile: "hybrid_rrf",
            strategies: [...SEARCH_PROFILES.hybrid_rrf.strategies],
            fallbackProfile: "keyword",
            enableQueryExpansion: false,
            enableReranking: allowReranking,
            maxExpansions: 0,
            fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
            basedOnIntent: primaryIntent,
            confidence,
            wasOverridden: false,
            reason:
              "Low-confidence keyword query; widened to hybrid_rrf for balanced recall.",
          };
        }

        return {
          profile: "keyword",
          strategies: [...SEARCH_PROFILES.keyword.strategies],
          fallbackProfile: "fuzzy",
          enableQueryExpansion: false,
          enableReranking: allowReranking,
          maxExpansions: 0,
          fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
          basedOnIntent: primaryIntent,
          confidence,
          wasOverridden: false,
          reason:
            "Concise keyword query; selected fast PostgreSQL FTS with fuzzy fallback.",
        };
      }

      case "semantic_question": {
        return {
          profile: "production_default",
          strategies: [...SEARCH_PROFILES.production_default.strategies],
          fallbackProfile: "keyword",
          enableQueryExpansion: allowExpansion,
          enableReranking: allowReranking,
          maxExpansions: allowExpansion ? 2 : 0,
          fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
          basedOnIntent: primaryIntent,
          confidence,
          wasOverridden: false,
          reason:
            "Natural-language question; selected production_default (expansion + hybrid RRF + reranking).",
        };
      }

      case "multi_intent": {
        return {
          profile: "production_default",
          strategies: [...SEARCH_PROFILES.production_default.strategies],
          fallbackProfile: "hybrid_rrf",
          enableQueryExpansion: allowExpansion,
          enableReranking: allowReranking,
          maxExpansions: allowExpansion ? 3 : 0,
          fuzzyThreshold: options.fuzzyThreshold ?? DEFAULT_FUZZY_THRESHOLD,
          basedOnIntent: primaryIntent,
          confidence,
          wasOverridden: false,
          reason:
            "Multi-intent query detected; selected production_default with expanded query coverage (maxExpansions=3).",
        };
      }
    }
  }

  private validateOptions(options: StrategySelectionOptions): void {
    if (options.fuzzyThreshold !== undefined) {
      if (
        !Number.isFinite(options.fuzzyThreshold) ||
        options.fuzzyThreshold < 0 ||
        options.fuzzyThreshold > 1
      ) {
        throw new Error("fuzzyThreshold must be a number between 0 and 1.");
      }
    }
  }
}

export const strategySelectorService = new StrategySelectorService();
