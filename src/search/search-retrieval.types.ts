import type {
  ProductionSearchProfile,
  SearchStrategyName,
  StrategyExecutionError,
  StrategyTiming,
} from "../knowledge-base/search/index.js";

import type { SearchServiceResult } from "./search.types.js";
import type { SelectedSearchPlan } from "./strategy-selector.types.js";

export interface SearchRetrievalInput {
  tenantId: string;
  query: string;
  plan: SelectedSearchPlan;
  /** Desired final top-K; retrieval over-fetches by default for Phase 5.5 ranking. */
  topK?: number;
  /** Explicit candidate pool size to fetch before ranking (1–100). */
  candidatePoolSize?: number;
  /** Run plan.fallbackProfile when primary profile returns 0 results. Defaults to true. */
  fallbackOnEmpty?: boolean;
  /** Optional caller tracing IDs. */
  agentId?: string;
  agentRunId?: string;
}

export type FallbackTrigger = "none" | "empty_results" | "primary_error";

export interface SearchRetrievalResponse {
  requestId: string;
  tenantId: string;
  query: string;
  plannedProfile: ProductionSearchProfile;
  executedProfile: ProductionSearchProfile;
  fallbackProfile: ProductionSearchProfile;
  usedPlanFallback: boolean;
  fallbackTrigger: FallbackTrigger;
  fallbackReason: string | null;
  candidatePoolSize: number;
  totalCandidates: number;
  latencyMs: number;
  strategiesRequested: SearchStrategyName[];
  strategiesSucceeded: SearchStrategyName[];
  timings: StrategyTiming[];
  errors: StrategyExecutionError[];
  candidates: SearchServiceResult[];
}
