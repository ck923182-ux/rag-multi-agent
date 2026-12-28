import type {
  ProductionSearchProfile,
  SearchStrategyName,
} from "../knowledge-base/search/index.js";

import type { QueryIntent } from "./query-classifier.types.js";

export interface StrategySelectionOptions {
  /** Force a specific Phase 4 search profile, bypassing intent-based selection. */
  preferredProfile?: ProductionSearchProfile;
  /** Disable query expansion globally for this request (cannot force-enable on exact lookups unless overridden). */
  allowQueryExpansion?: boolean;
  /** Disable reranking globally for this request. */
  allowReranking?: boolean;
  /** Override the trigram similarity threshold for fuzzy search (0–1). */
  fuzzyThreshold?: number;
}

export interface SelectedSearchPlan {
  profile: ProductionSearchProfile;
  strategies: SearchStrategyName[];
  fallbackProfile: ProductionSearchProfile;
  enableQueryExpansion: boolean;
  enableReranking: boolean;
  maxExpansions: number;
  fuzzyThreshold: number;
  basedOnIntent: QueryIntent;
  confidence: number;
  wasOverridden: boolean;
  reason: string;
}
